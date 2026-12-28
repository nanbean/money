const moment = require('moment-timezone');
// uuid v3 의 'uuid/v1' 서브패스는 v7 부터 없어졌다.
const { v1: uuidv1 } = require('uuid');
const messaging = require('./messaging');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { retryWithBackoff } = require('../utils/retry');
const config = require('../config');
const settingService = require('./settingService');
const transactionService = require('./transactionService');
const notificationService = require('./notificationService');

const apiKey = process.env.GEMINI_API_KEY;
const genAI = new GoogleGenerativeAI(apiKey);

// temperature·topP·topK 는 두지 않는다. 3.6 Flash 부터 무시되고, 다음 모델부터는
// 400 INVALID_ARGUMENT 를 낸다 (2026-10 Gemini API 공지).
const generationConfig = {
	maxOutputTokens: 8192,
	responseMimeType: 'text/plain'
};

let model;
const systemInstructionBase = 'Below are the expense categories. Just respond with the category only. If you can\'t find the category, reply with 분류없음\n';

const initGeminiModel = async () => {
	if (model) return;
	const categoryList = await settingService.getCategoryList();
	const categoryListString = (categoryList || []).filter((item) => !item.startsWith('[')).join(', ');
	const systemInstruction = systemInstructionBase + categoryListString;
	model = genAI.getGenerativeModel({
		model: config.geminiModel,
		systemInstruction
	});
};


const _lastTransaction = {
	packageName: '',
	text: '',
	date: new Date()
};

const isDuplicatedTransaction = (body) => {
	if (_lastTransaction.packageName === body.packageName && _lastTransaction.text === body.text) {
		const diff = new Date() - _lastTransaction.date;
		if (diff < 10 * 1000) {
			return true;
		}
	}
	return false;
};

const setLastTransaction = (body) => {
	_lastTransaction.packageName = body.packageName;
	_lastTransaction.text = body.text;
	_lastTransaction.date = new Date();
};

// 로마자로 적힌 한국 상호를 한글로 바꾼다. Amex 같은 해외 카드는 한국 가맹점을
// 결제망 등록 이름(로마자 음차)으로 보낸다 — 'DEOJEIMAKES JUSIKHOESA'(더제이메이크스
// 주식회사), 'JEONGYUKJEOM'(정육점). 원래 영어인 상호('WAL-MART.COM')는 그대로 둔다.
//
// 분류용 모델과 지시문이 달라 따로 둔다. 답은 JSON 으로만 받고, 형식이 다르거나 한글이
// 아니면 바꾸지 않는다 — 엉뚱한 답이 와도 이름이 이상하게 바뀌지 않게.
let koreanNameModel;
const KOREAN_NAME_INSTRUCTION = [
	'You read merchant names from card transaction notifications.',
	'If the name is a Korean business name written in Latin letters (romanized Korean, e.g. Revised Romanization),',
	'reply with the business name in Hangul. Keep branch or location words in Hangul too.',
	'If it is an English or other foreign-language name, a global brand, a website, or you are not confident, reply null.',
	'Reply only with JSON: {"korean": "<Hangul name>"} or {"korean": null}.'
].join(' ');

const looksRomanized = (payee) => /[A-Za-z]/.test(payee || '') && /^[A-Za-z0-9 .,&'()*/-]+$/.test(String(payee).trim());

const findKoreanNameFromGemini = async (payee) => {
	if (!looksRomanized(payee)) return null;
	try {
		if (!koreanNameModel) {
			koreanNameModel = genAI.getGenerativeModel({ model: config.geminiModel, systemInstruction: KOREAN_NAME_INSTRUCTION });
		}
		const chat = koreanNameModel.startChat({
			// 256 이면 thinking 토큰까지 한도에 들어가 JSON 이 중간에 잘렸다
			// (2026-11-02 'SSIYU(CU)DONGTANJIOJEOM' → Unterminated string).
			generationConfig: { maxOutputTokens: 2048, responseMimeType: 'application/json' },
			history: []
		});
		const result = await retryWithBackoff(() => chat.sendMessage(String(payee).trim()), { label: 'findKoreanNameFromGemini' });
		const korean = JSON.parse(result.response.text()).korean;
		if (typeof korean !== 'string') return null;
		const name = korean.normalize('NFC').trim();
		// 한글이 들어 있고 한 줄 길이일 때만 쓴다.
		return /[가-힣]/.test(name) && !/[\r\n]/.test(name) && name.length <= 40 ? name : null;
	} catch (error) {
		console.error('Error finding Korean name from Gemini:', error?.message || error);
		return null;
	}
};

const findCategoryFromGemini = async (transaction) => {
	if (!model) {
		await initGeminiModel();
	}
	const chatSession = model.startChat({
		generationConfig,
		history: []
	});

	try {
		const result = await retryWithBackoff(
			() => chatSession.sendMessage(`What is the best expense category for ${transaction.payee}?`),
			{ label: 'findCategoryFromGemini' }
		);
		return result.response.text().replace(/\s+$/g, '');
	} catch (error) {
		console.error('Error finding category from Gemini:', error);
		return '분류없음';
	}
};

// 가맹점 이름 비교용 키. 대소문자·공백·한글 정규화 차이는 같은 가맹점으로 본다 —
// NH 는 'aliexpress', Amex 는 'ALIEXPRESS' 로 와서 같은 곳이 따로 쌓였다.
// 화면(src/utils/payee.js)도 같은 규칙으로 묶는다.
const payeeKey = (payee) => String(payee || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// 매칭된 과거 거래들에서 기준 표기를 고른다. 사용자가 이름을 고쳐 둔 거래(원래
// 이름이 originalPayee 에 남아 있다)의 표기를 먼저, 없으면 가장 많이 쓰인 표기.
const canonicalPayee = (matches) => {
	const score = new Map();
	for (const m of matches) {
		if (!m.payee) continue;
		score.set(m.payee, (score.get(m.payee) || 0) + 1 + (m.originalPayee ? 1000 : 0));
	}
	return [...score.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};

const matchHistory = (transactions, payee) => {
	const key = payeeKey(payee);
	return key
		? transactions.filter((i) => payeeKey(i.payee) === key || payeeKey(i.originalPayee) === key)
		: [];
};

// 과거 거래에서 이름과 분류를 가져온다. 원래 표기(originalPayee)는 이미 있으면
// 덮지 않는다 — 한글로 바꾼 뒤 이력을 다시 찾을 때 로마자 원문을 잃지 않게.
const applyHistory = (matches, transaction) => {
	// Pick the most frequent (category, subcategory) pair across all past
	// transactions with this payee. A one-off manual override is outvoted by
	// the historical norm and won't pollute future auto-categorization.
	const tally = new Map();
	for (const m of matches) {
		const key = JSON.stringify([m.category || '', m.subcategory || '']);
		tally.set(key, (tally.get(key) || 0) + 1);
	}
	const [bestKey] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
	const [bestCategory, bestSubcategory] = JSON.parse(bestKey);

	const canonical = canonicalPayee(matches);
	if (canonical && canonical !== transaction.payee) {
		if (!transaction.originalPayee) transaction.originalPayee = transaction.payee;
		transaction.payee = canonical;
	}
	if (bestCategory) {
		transaction.category = bestCategory;
	}
	if (bestSubcategory) {
		transaction.subcategory = bestSubcategory;
	}
};

const findCategoryByPayee = async (transactions, transaction) => {
	const matches = matchHistory(transactions, transaction.payee);
	if (matches.length > 0) {
		applyHistory(matches, transaction);
		return transaction;
	}

	// 처음 보는 로마자 상호면 한글로 바꿔 본다. 바꾼 이름으로 이력이 있으면(국내
	// 카드로 같은 가게에서 결제한 적이 있으면) 그 이름·분류를 쓴다.
	const korean = await findKoreanNameFromGemini(transaction.payee);
	if (korean) {
		console.log('korean name from Gemini: ', transaction.payee, '->', korean);
		transaction.originalPayee = transaction.payee;
		transaction.payee = korean;
		const koreanMatches = matchHistory(transactions, korean);
		if (koreanMatches.length > 0) {
			applyHistory(koreanMatches, transaction);
			return transaction;
		}
	}

	const category = await findCategoryFromGemini(transaction);
	console.log('category from Gemini: ', category);
	const splitCategory = category.split(':');

	transaction.category = splitCategory[0];
	if (splitCategory.length > 1) {
		transaction.subcategory = splitCategory[1];
	}

	return transaction;
};

// 취소 알림의 원거래 후보를 고른다. 고치지는 않는다.
//
// 자동 적용은 하지 않기로 했다. 2026년 카드 거래 248건 중 81건(32.7%)이
// '계좌 + 날짜 + 상호' 가 같은 묶음에 있고 (2026-08-05 쿠팡 −68,400 / −20,750
// / −20,500 처럼), 부분취소는 취소액이 원금액보다 작아 금액 조건이 상한만
// 걸어준다. 실측 재생에서 같은 상호의 다른 결제를 집는 일이 실제로 나왔다.
//
// 그래서 사람이 고르도록 후보만 추려 알린다.
const findCancelCandidates = (transactions, cancel) => {
	const accountId = `account:CCard:${cancel.account}`;

	// 알림의 상호는 거래에 저장된 payee 보다 길게 온다 ('쿠팡(쿠페이)-쿠' vs
	// '쿠팡'). findCategoryByPayee 가 과거 표본 이름으로 바꿔치기 하기 때문이다.
	// 어느 쪽이 길지 모르니 양방향 접두어로 본다 — 알림이므로 넓게 잡아도
	// 데이터가 상하지 않는다.
	const merchantMatches = (payee) => {
		const p = String(payee || '');
		if (!p) return false;
		return cancel.merchant.startsWith(p) || p.startsWith(cancel.merchant);
	};

	const pick = (dates) => (transactions || [])
		.filter((t) => t.accountId === accountId
			&& dates.includes(t.date)
			&& merchantMatches(t.payee)
			// 취소액을 흡수할 수 있어야 원거래다. 이미 0원인 건은 걸러진다.
			&& Math.abs(t.amount) >= cancel.amount)
		.sort((a, b) => Math.abs(a.amount) - Math.abs(b.amount));

	const exact = pick([cancel.usedDate]);
	if (exact.length > 0) return { candidates: exact, widened: false };

	// 이용일과 거래 날짜가 어긋나는 경우가 있다 (승인일로 적힌 건, 손 입력).
	// 후보가 없을 때만 넓힌다.
	const near = [];
	for (let d = -3; d <= 3; d += 1) {
		if (d === 0) continue;
		near.push(moment(cancel.usedDate, 'YYYY-MM-DD').add(d, 'days').format('YYYY-MM-DD'));
	}
	return { candidates: pick(near), widened: true };
};

const MAX_CANCEL_CANDIDATES = 5;

const formatCancelNotice = (cancel, candidates, widened) => {
	const won = (n) => n.toLocaleString('en-US');
	const head = `${cancel.account} · ${cancel.kind} ${won(cancel.amount)}원\n`
		+ `${cancel.merchant} · ${cancel.usedDate} 이용건`;

	if (candidates.length === 0) {
		return `${head}\n\n후보를 찾지 못했습니다. 직접 확인이 필요합니다.`;
	}

	const lines = candidates.slice(0, MAX_CANCEL_CANDIDATES).map((t) => {
		const after = t.amount + cancel.amount;
		return `${t.date} ${won(t.amount)} → ${won(after)}`;
	});
	const more = candidates.length > MAX_CANCEL_CANDIDATES
		? `\n… 외 ${candidates.length - MAX_CANCEL_CANDIDATES}건`
		: '';

	return `${head}\n\n후보 ${candidates.length}건${widened ? ' (이용일 ±3일)' : ''}\n`
		+ lines.join('\n') + more;
};

const formatStatementNotice = (statement) => {
	const due = moment(statement.dueDate, 'YYYY-MM-DD').format('M/D');
	const head = `${statement.account} ${due} ${statement.amount.toLocaleString('en-US')}원 결제 예정`;

	// 출금 은행과 기준일은 원문에만 있는 정보라 잃지 않게 둘째 줄로 남긴다.
	const parts = [];
	if (statement.bank) parts.push(`${statement.bank} 출금`);
	if (statement.baseDate) parts.push(`${statement.baseDate} 기준`);

	return parts.length > 0 ? `${head}\n${parts.join(' · ')}` : head;
};

const formatWithdrawalNotice = (withdrawal) => {
	const paid = moment(withdrawal.date, 'YYYY-MM-DD').format('M/D');
	const head = `${withdrawal.account} ${paid} ${withdrawal.amount.toLocaleString('en-US')}원 출금`;

	// 청구액과 출금액이 다르면 일부만 빠져나간 것이다. 남은 금액이 있다는
	// 뜻이라 원문의 청구액을 같이 보여 준다.
	const parts = [];
	if (withdrawal.billed && withdrawal.billed !== withdrawal.amount) {
		parts.push(`청구 ${withdrawal.billed.toLocaleString('en-US')}원`);
	}
	if (withdrawal.month) parts.push(`${withdrawal.month} 결제대금`);

	return parts.length > 0 ? `${head}\n${parts.join(' · ')}` : head;
};

// 하이패스 청구 합계가 아직 정산되지 않은 도로비 건별 기록과 맞는지 본다.
// 하이패스 알림을 놓친 통행이 있으면 합계가 모자란다.
//
// 정산 여부는 도로비 거래의 tollBilled 필드에 남긴다 (값은 결제예정일, 하이패스를
// 건별로 적기 전의 옛 도로비는 'legacy'). 미청구 = tollBilled 가 없는 도로비 중
// 결제예정일 전월 말까지의 것. 일치할 때만 표시하므로 늦게 청구된 통행
// (09-23 통행이 11/16 청구에 들어갔다)은 다음 청구에서 함께 맞춰진다.
// 같은 청구가 다시 와도 결과가 같도록 그 청구로 표시된 건도 센다.
const checkTollBill = (transactions, tollCheck) => {
	const through = moment(tollCheck.dueDate, 'YYYY-MM-DD').subtract(1, 'month').endOf('month').format('YYYY-MM-DD');
	const accountId = `account:CCard:${tollCheck.account}`;
	const tolls = (transactions || []).filter((t) => t.accountId === accountId
		&& t.payee === '도로비'
		&& typeof t.date === 'string' && t.date <= through
		&& (!t.tollBilled || t.tollBilled === tollCheck.dueDate));
	const unbilled = tolls.reduce((sum, t) => sum - (Number(t.amount) || 0), 0);

	return {
		through,
		tolls,
		unbilledAmount: unbilled,
		matched: unbilled === tollCheck.amount
	};
};

const formatTollCheckNotice = (tollCheck, result) => {
	const won = (n) => `${n.toLocaleString('en-US')}원`;
	const billed = `청구 ${won(tollCheck.amount)}(${tollCheck.count}건)`;
	const through = moment(result.through, 'YYYY-MM-DD').format('M/D');
	const recorded = `${through}까지 미청구 도로비 ${won(result.unbilledAmount)}`;
	if (result.matched) return `${tollCheck.account} 하이패스 ${billed} = ${recorded}`;
	const diff = tollCheck.amount - result.unbilledAmount;
	return `${tollCheck.account} 하이패스 ${billed} ≠ ${recorded}\n차이 ${diff > 0 ? '+' : ''}${won(diff)}`;
};

const formatNotification = (transaction) => {
	if (!transaction) {
		return '';
	}
	const { amount, payee, category, subcategory } = transaction;
	return `amount: ${amount},\npayee: ${payee},\ncategory: ${category}${subcategory ? `:${subcategory}` : ''}`;
};

// Robinhood 가 보내는 거래 아닌 알림. 상호 자리에 이 문구가 그대로 실려 와서,
// 거르지 않으면 'Upcoming payment' 가 가계부에 상호로 남는다.
//
// 안드로이드와 iOS 파서가 같이 쓴다. 상호가 오는 자리만 다를 뿐 (title / 본문 첫 줄)
// 알림 종류는 같은 서비스라 동일하다.
const ROBINHOOD_NON_TRANSACTION_TITLES = [
	'Refund: ',
	'Upcoming payment',
	'Important notice',
	'Your transfer is complete',
	'Your withdrawal is complete',
	'Your monthly interest deposit',
	'Your monthly interest deposits'
];

const isRobinhoodNonTransaction = (title) =>
	ROBINHOOD_NON_TRANSACTION_TITLES.some((t) => title.startsWith(t));

// 카카오톡 삼성카드 금액 줄: '12/27 08:18 에스케이플래 7,500원'. 상호에 공백이 들어갈 수 있다.
const SAMSUNG_KAKAO_LINE = /(\d{2}\/\d{2})\s+\d{1,2}:\d{2}\s+(.+?)\s+([\d,]+)원/;

const parsers = [
	{
		// 카드사를 가리지 않는 취소 안전망. 승인취소를 거래로 만들지 않는다.
		//
		// 카드사별 파서가 취소를 따로 처리하면 상호·이용일·금액까지 담아 취소
		// 후보를 알릴 수 있으므로 그쪽에 양보한다. 여기서 먼저 잡으면 그 정보가
		// 통째로 버려지고 ⚠️ 만 남는다 — 롯데카드 '승인취소' 가 실제로 그랬다.
		matcher: (body) =>
			body.text.match(/승인취소/g) && !/^ios\.(lottecard|KakaoTalk\.SamsungCard)$/i.test(body.packageName || ''),
		parser: () => ({})
	},
	{
		matcher: (body) => body.packageName.match(/com\.ex\.plus_hipasscard/i),
		parser: (body) => {
			const amountMatch = body.text.replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: 'KB체크카드',
				transaction: {
					date: moment().format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: '도로비',
					category: '교통비',
					subcategory: '도로비&주차비'
				}
			};
		}
	},
	{
		// iOS 고속도로 하이패스 알림.
		//
		//   '하이패스카드 사용내역 알림'
		//   '2026/09/25 07:14:45 기흥-서울 0원'
		//
		// 안드로이드 하이패스 알림(com.ex.plus_hipasscard)과 달리 본문에 날짜가
		// 있어 추측하지 않는다. 구간은 상호가 아니라 메모로 남긴다 — 상호를
		// '도로비' 로 고정해야 이력 분류와 리포트에서 한 항목으로 모인다.
		matcher: (body) => body.packageName.match(/^ios\.ex$/i),
		parser: (body) => {
			const m = body.text.match(/(\d{4}\/\d{2}\/\d{2})\s+\d{2}:\d{2}:\d{2}\s+(.+?)\s+([\d,]+)\s*원/);
			if (!m) return {};

			const [, dateText, section, amountText] = m;
			const amount = parseInt(amountText.replace(/[^0-9]/g, ''), 10);

			// 0원 통행은 지출이 아니다. 원장에 넣어도 리포트에 빈 줄만 늘고,
			// 그냥 두면 금액이 0 이라 기록 조건에 걸려 ⚠️ 가 뜬다 — 파서 고장과
			// 구분이 안 되므로 버리는 것을 명시한다.
			if (amount === 0) {
				return { options: { ignored: 'zero-amount' } };
			}

			return {
				account: 'KB카드',
				transaction: {
					date: moment(dateText, 'YYYY/MM/DD').format('YYYY-MM-DD'),
					amount: amount * -1,
					payee: '도로비',
					category: '교통비',
					subcategory: '도로비&주차비',
					// 어느 구간인지는 원문에만 있는 정보다.
					memo: section.trim()
				},
				// 분류가 확정적이라 Gemini 에 묻지 않는다.
				options: { fixedCategory: true }
			};
		}
	},
	{
		matcher: (body) => body.packageName.match(/com\.kbcard\.kbkookmincard/i),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[2] && items[2].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			// 첫 줄이 'KB국민카드1*8*승인' 또는 '...취소' 다.
			// '승인취소' 문구는 배열 맨 앞 파서가 먼저 잡아 여기까지 오지 않는다.
			//
			// 취소는 거래를 만들지 않는다. 원본을 자동으로 찾아 고치려면 상호·금액·
			// 날짜로 지목해야 하는데, 실측 재생에서 같은 상호의 다른 결제를 집는
			// 경우가 나왔다 (취소 6,000 이 -6,500 결제를, 취소 11,600 이 -17,900
			// 결제를 골랐다). 사람이 판단하는 편이 안전하다.
			if ((items[0] || '').trim().endsWith('취소')) return {};

			return {
				account: 'KB카드',
				transaction: {
					date: items[3] && moment(items[3], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[4],
					category: '분류없음'
				}
			};
		}
	},
	{
		// iOS KB Pay. 네 형식으로 온다.
		//   '\n[KB Pay 사용 알림] 신용 6036 09/02 16:13 14,160원 11번가 승인 '
		//   'KB국민카드6036승인 김*심님 14,160원 일시불 09/02 16:13 11번가 누적120,830'
		//   '\nKB국민카드8031 승인\n김*심\n25,790원 09/22\n삼천리(주) '
		//   '\nKB국민카드\n후불교통(신용)\n28건 51,250원\n09/15 결제예정 '
		//
		// 둘 다 한 줄이고 앞뒤에 개행·공백이 붙는다. 상호 위치가 고정되지 않고
		// 공백도 들어가므로('셀렉토커피 동탄') 인덱스 분할 대신 뒤에서부터 최소
		// 일치시킨다. 개행만 공백으로 바꾼다 — 공백 전체를 정규화하면 상호에 든
		// 전각 공백('（유）　아웃백')이 뭉개진다.
		matcher: (body) => body.packageName.match(/^ios\.KBPay$/i),
		parser: (body) => {
			// 카드번호로 계좌를 가른다. 한 앱에서 여러 사람의 카드 알림이 온다.
			// 모르는 번호는 거래를 만들지 않는다 — 엉뚱한 계좌에 기록하는 것보다
			// 알림만 띄우고 사람이 판단하게 두는 편이 낫다.
			const ACCOUNT_BY_CARD = {
				6036: 'KB카드',
				8031: 'KB카드',
				8033: 'KB카드오은미',
				// 0 으로 시작하므로 문자열 키로 둔다. 숫자로 쓰면 89 가 된다.
				'0089': 'KB카드오은미'
			};

			const line = body.text.replace(/\r?\n/g, ' ').trim();

			// '[KB국민카드] <번호> <이름> <상호> <MM/DD> 이용건 <MM/DD> 부분취소(-<금액>원)'
			//
			// 취소는 거래를 만들지 않는다. 원거래를 자동으로 지목할 수 없어서다
			// (findCancelCandidates 주석 참고). 대신 후보를 추려 알린다.
			//
			// 전액취소 문구는 샘플을 본 적이 없다. '취소' 로도 받아 두지만,
			// '승인취소' 로 온다면 배열 맨 앞 파서가 먼저 잡아 여기까지 오지 않는다.
			const cancel = line.match(
				/\[KB국민카드\]\s*(\d{4})\s+\S+\s+(.+?)\s+(\d{2}\/\d{2})\s*이용건\s+\d{2}\/\d{2}\s*(부분취소|전체취소|취소)\s*\(\s*-?([\d,]+)원\s*\)/
			);
			if (cancel) {
				const [, cardNumber, merchant, usedText, kind, amountText] = cancel;
				const account = ACCOUNT_BY_CARD[cardNumber];
				if (!account) return {};

				// 이용일은 지난 날짜다. 연초에 지난해 12월 이용건 취소가 오면
				// MM/DD 파싱이 올해 12월로 떨어지므로 한 해를 뺀다.
				const used = moment(usedText, 'MM/DD');
				if (used.diff(moment(), 'days') > 180) {
					used.subtract(1, 'year');
				}

				return {
					options: {
						cancellation: {
							account,
							merchant: merchant.trim(),
							usedDate: used.format('YYYY-MM-DD'),
							amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10),
							kind
						}
					}
				};
			}

			// '[KB국민카드]<이름>님 <MM/DD> 결제금액 <금액>원. 감사합니다. (<MM/DD>기준)'
			// '[KB국민카드]<이름>님 <MM/DD> 결제금액 <금액>원. 포인트리잔액1,738(<MM/DD>기준)'
			//
			// 결제금액 안내. 개별 승인은 이미 원장에 있으므로 거래로 만들지 않고
			// '💳 결제 예정' 으로 알린다 (2026-11-05 두 건이 no-transaction ⚠️ 로 떴다).
			// 카드번호가 없어 이름으로 계좌를 가른다. 모르는 이름이어도 안내라서
			// 버리지 않고 이름을 붙여 알린다.
			const bill = line.match(/\[KB국민카드\]\s*(\S+?)님\s+(\d{2}\/\d{2})\s*결제금액\s*([\d,]+)원/);
			if (bill) {
				const [, name, dueText, amountText] = bill;
				const ACCOUNT_BY_NAME = { 오은미: 'KB카드오은미', 김정심: 'KB카드' };

				// 결제예정일은 앞을 보는 날짜다 (후불교통과 같은 연말 보정).
				const dueDate = moment(dueText, 'MM/DD');
				if (dueDate.diff(moment(), 'days') < -180) {
					dueDate.add(1, 'year');
				}
				const base = line.match(/\(\s*(\d{1,2}\/\d{1,2})\s*기준\s*\)/);

				return {
					options: {
						statement: {
							account: ACCOUNT_BY_NAME[name] || `KB국민카드 ${name}`,
							dueDate: dueDate.format('YYYY-MM-DD'),
							amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10),
							bank: null,
							baseDate: base ? base[1] : null
						}
					}
				};
			}

			// 'KB국민카드 후불교통(신용) <건수>건 <금액>원 <MM/DD> 결제예정'
			// 'KB국민카드 교통(신용) <건수>건 <금액>원 하이패스 <건수>건 <금액>원 <MM/DD> 결제예정'
			//   (2026-11 부터 온 형식. 기존 정규식에 안 맞아 no-transaction 이 됐다.)
			//
			// 하이패스 줄은 기록하지 않는다. 통행마다 오는 하이패스 알림이 이미
			// KB카드 '도로비'로 건별 기록하고 있어 여기서 또 적으면 두 번 잡힌다.
			// 대신 정산 안 된 도로비 합계와 맞는지 확인해 알린다 (options.tollCheck).
			//
			// 후불교통은 탈 때마다 알림이 오지 않고 청구 예정액으로 한 번에 온다.
			// 카드번호가 본문에 없어 계좌를 가릴 수 없으므로 KB카드로 둔다.
			//
			// 날짜는 결제예정일이다. 카드 명세서에 그 날짜로 찍히고, 같은 청구건이
			// 건수를 늘려 다시 와도 같은 날짜로 모인다 (dedupeKey 참고).
			const transit = line.match(/(?:후불교통|교통\(신용\))\S*\s+(\d+)건\s+([\d,]+)원[\s\S]*?(\d{2}\/\d{2})\s*결제예정/);
			if (transit) {
				const [, count, amountText, dateText] = transit;

				// 결제예정일은 앞을 보는 날짜다. 12월에 '01/15 결제예정' 이 오면
				// MM/DD 파싱이 올해 1월로 떨어지므로 한 해를 더한다.
				const due = moment(dateText, 'MM/DD');
				if (due.diff(moment(), 'days') < -180) {
					due.add(1, 'year');
				}

				const toll = line.match(/하이패스\s+(\d+)건\s+([\d,]+)원/);

				return {
					account: 'KB카드',
					transaction: {
						date: due.format('YYYY-MM-DD'),
						amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10) * -1,
						payee: '후불교통',
						// 기존 교통비 거래가 모두 '교통비:대중교통' 이라 맞춰 둔다.
						category: '교통비',
						subcategory: '대중교통',
						// 금액이 왜 바뀌었는지 알 수 있게 건수를 남긴다. 하이패스 청구액은
						// 보기 위한 것이다 (정산 상태는 도로비의 tollBilled 에 있다).
						memo: toll ? `${count}건 · 하이패스 ${toll[1]}건 ${toll[2]}원` : `${count}건`
					},
					options: {
						// 같은 청구건은 쌓지 않고 갱신한다.
						dedupeKey: '후불교통',
						// 분류가 확정적이라 Gemini 에 묻지 않는다.
						fixedCategory: true,
						tollCheck: toll ? {
							account: 'KB카드',
							dueDate: due.format('YYYY-MM-DD'),
							count: parseInt(toll[1], 10),
							amount: parseInt(toll[2].replace(/[^0-9]/g, ''), 10)
						} : undefined
					}
				};
			}

			// '[KB Pay 사용 알림] 신용|체크 <번호> <MM/DD> <HH:mm> <금액>원 <상호> 승인'
			// 취소 문구의 실제 샘플을 본 적이 없어 승인만 거래로 만든다.
			const pay = line.match(
				/\]\s*(?:신용|체크)\s+(\d{4})\s+(\d{2}\/\d{2})\s+\d{1,2}:\d{2}\s+([\d,]+)원\s+(.+?)\s*승인\s*$/
			);
			if (pay) {
				const [, cardNumber, dateText, amountText, payee] = pay;
				const account = ACCOUNT_BY_CARD[cardNumber];
				if (!account) return {};

				return {
					account,
					transaction: {
						date: moment(dateText, 'MM/DD').format('YYYY-MM-DD'),
						amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10) * -1,
						payee,
						category: '분류없음'
					}
				};
			}

			// 'KB국민카드<번호>[ ]승인|취소 <이름> <금액>원 [일시불] <MM/DD> [<HH:mm>] <상호> [누적...]'
			//
			// 카드번호와 상태 사이의 공백, 그리고 시각은 오기도 하고 안 오기도
			// 한다. 실측 원문 둘을 나란히 두면 차이가 보인다.
			//
			//   'KB국민카드6036승인 김*심님 14,160원 일시불 09/02 16:13 11번가 누적120,830'
			//   'KB국민카드8031 승인 김*심 25,790원 09/22 삼천리(주)'
			//
			// 둘 다 필수로 보던 동안 아래 형식이 no-transaction 으로 떨어졌다.
			// 시각을 선택으로 둬도 상호가 밀리지는 않는다 — 정규식이 있으면 먼저
			// 시각으로 붙인다.
			//
			// 누적 필드에 접두어가 붙는 경우까지 받는다 — NH 는 '총누적' 으로
			// 실측됐고, 안 떼면 상호에 그대로 붙어 카테고리 분류까지 틀어진다.
			const card = line.match(
				/KB국민카드([0-9*]+)\s*(승인|취소)\s+\S+\s+([\d,]+)원(?:\s+(?!\d{2}\/\d{2})\S+)*\s+(\d{2}\/\d{2})(?:\s+\d{1,2}:\d{2})?\s+(.+?)(?:\s+\S*누적[\d,]+원?)?\s*$/
			);
			if (card) {
				const [, cardNumber, kind, amountText, dateText, payee] = card;
				const account = ACCOUNT_BY_CARD[cardNumber];
				if (!account) return {};

				// 취소는 거래를 만들지 않는다 — 안드로이드 파서 주석 참고.
				// 대신 부분취소처럼 원거래 후보를 알린다. 빈 결과를 돌려주면
				// ⚠️ 'Failed to parse' 로 떨어져 파서 고장과 구분되지 않는다
				// (2026-12-14 22:00 쿠팡 32,600 취소가 그랬다).
				if (kind === '취소') {
					// 이용일은 지난 날짜다. 연초에 지난해 12월 이용건 취소가 오면
					// MM/DD 파싱이 올해 12월로 떨어지므로 한 해를 뺀다.
					const used = moment(dateText, 'MM/DD');
					if (used.diff(moment(), 'days') > 180) {
						used.subtract(1, 'year');
					}

					return {
						options: {
							cancellation: {
								account,
								merchant: payee.trim(),
								usedDate: used.format('YYYY-MM-DD'),
								amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10),
								kind
							}
						}
					};
				}

				return {
					account,
					transaction: {
						date: moment(dateText, 'MM/DD').format('YYYY-MM-DD'),
						amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10) * -1,
						payee,
						category: '분류없음'
					}
				};
			}

			return {};
		}
	},
	{
		// iOS 롯데카드. 전부 생활비카드로 기록한다.
		//
		//   '\n십일번가 주식회사\n13,050원 승인\nLOCA LIKIT 2.0(7*2*)\n일시불, 09/02 22:08\n누적금액 880,801원'
		//   '\n십일번가 주식회사\n13,050원 승인취소\nLOCA LIKIT 2.0(7*2*)\n일시불, 09/02 22:08\n누적금액 880,801원'
		//
		// KB 와 순서가 반대다 — 상호가 첫 줄이고 금액·상태가 둘째 줄이다. 앞에
		// 개행이 붙고, 마지막에 '누적금액' 줄이 온다.
		//
		// 상태는 정확히 '승인' 일 때만 거래를 만든다. '승인취소' 는 배열 맨 앞
		// 파서도 잡지만 여기서도 독립적으로 걸러 순서에 의존하지 않게 한다.
		// 모르는 상태 문구('부분취소' 등)도 같이 막힌다.
		matcher: (body) => body.packageName.match(/^ios\.lottecard$/i),
		parser: (body) => {
			const lines = body.text.split('\n').map((l) => l.trim()).filter(Boolean);

			// 급여 입금 안내. 롯데카드 앱이 연결된 계좌의 입금을 알려 주는 것이지
			// 카드 거래가 아니다. 금액이 있어 no-transaction ⚠️ 가 떴다 (2026-12-20).
			//
			//   '이번 달 급여 입금완료'
			//   '입금액은 4,239,770원 입니다.'
			if (/입금\s*완료|입금액은/.test(body.text)) {
				return { options: { ignored: 'income-notice' } };
			}

			// 이용대금 안내. 청구서가 확정됐다는 안내지 거래가 아니다.
			//
			//   '이용대금 안내 (09/10) 기준'
			//   '09/21 신한 978,135원 결제 예정입니다.'
			//
			// 아래 승인 로직은 '<금액>원 <상태>' 로 시작하는 줄을 찾는데 여기엔
			// 그런 줄이 없어 파싱 실패로 ⚠️ 가 떴다. 카드 결제는 이미 개별 승인
			// 알림으로 기록돼 있으므로 원장은 건드리지 않고, 언제 얼마가 빠져
			// 나가는지만 읽기 좋게 알린다.
			if (/이용대금\s*안내/.test(body.text)) {
				// 은행명은 없이 올 수도 있어 선택으로 둔다.
				const due = body.text.match(/(\d{1,2}\/\d{1,2})\s+(?:(\S+)\s+)?([\d,]+)원\s*결제\s*예정/);
				if (!due) return {};

				const [, dueText, bank, amountText] = due;

				// 결제예정일은 앞을 보는 날짜다. 12월에 '01/21 결제 예정' 이 오면
				// MM/DD 파싱이 올해 1월로 떨어지므로 한 해를 더한다.
				const dueDate = moment(dueText, 'MM/DD');
				if (dueDate.diff(moment(), 'days') < -180) {
					dueDate.add(1, 'year');
				}

				const base = body.text.match(/이용대금\s*안내\s*\(\s*(\d{1,2}\/\d{1,2})\s*\)/);

				return {
					options: {
						statement: {
							account: '생활비카드',
							dueDate: dueDate.format('YYYY-MM-DD'),
							amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10),
							bank: bank || null,
							baseDate: base ? base[1] : null
						}
					}
				};
			}

			// 결제대금 인출 안내. 위 '이용대금 안내' 로 예고된 돈이 실제로
			// 빠져나갔다는 통지다.
			//
			//   '결제대금 인출 안내'
			//   '09월 결제대금 978,135원 중 978,135원 09/21 출금되었습니다.'
			//
			// '이용대금' 이 아니라 '결제대금' 이라 위 분기에 걸리지 않고, 금액 줄이
			// '<금액>원 <상태>' 로 시작하지도 않아 승인 로직까지 흘러가 ⚠️ 가 떴다.
			//
			// 개별 승인은 이미 원장에 있고 이 출금은 카드값을 갚은 계좌 이체라
			// 지출로 적으면 두 번 세는 셈이 된다. 원장은 건드리지 않고 얼마가
			// 언제 빠져나갔는지만 알린다.
			if (/결제대금\s*인출/.test(body.text)) {
				// '978,135원 중 978,135원' — 앞이 청구액, 뒤가 실제 출금액이다.
				// 전액 출금이면 '중' 없이 한 번만 올 수 있어 앞쪽을 선택으로 둔다.
				const paid = body.text.match(/(?:([\d,]+)원\s*중\s*)?([\d,]+)원\s*(\d{1,2}\/\d{1,2})\s*출금/);
				if (!paid) return {};

				const [, billedText, amountText, dateText] = paid;

				// 출금일은 이미 지난 날짜다. 연초에 지난해 12월 출금 안내가 오면
				// MM/DD 파싱이 올해 12월로 떨어지므로 한 해를 뺀다.
				const date = moment(dateText, 'MM/DD');
				if (date.diff(moment(), 'days') > 180) {
					date.subtract(1, 'year');
				}

				const month = body.text.match(/(\d{1,2}월)\s*결제대금/);

				return {
					options: {
						withdrawal: {
							account: '생활비카드',
							date: date.format('YYYY-MM-DD'),
							amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10),
							billed: billedText ? parseInt(billedText.replace(/[^0-9]/g, ''), 10) : null,
							month: month ? month[1] : null
						}
					}
				};
			}

			// 후불교통 이용금액 안내. 아래 승인 로직과 줄 구성이 전혀 달라
			// (금액 줄이 '3,300원이 나왔어요' 라 '^금액원 상태' 에 안 걸린다)
			// 먼저 가른다.
			//
			//   '오*미님의 08월 후불교통 이용금액이에요!'
			//   '교통카드는 2번 이용해 3,300원이 나왔어요. '
			//   '이용금액은 09월 02일에 승인되었어요.'
			//
			// KB 와 달리 결제예정일이 아니라 실제 승인일이 온다. 그 날짜로 적는다.
			const transitLine = body.text.replace(/\r?\n/g, ' ');
			if (/후불교통/.test(transitLine)) {
				const countMatch = transitLine.match(/(\d+)번\s*이용/);
				const amountMatch = transitLine.match(/([\d,]+)원/);
				const dateMatch = transitLine.match(/(\d{1,2})월\s*(\d{1,2})일에\s*승인/);

				if (!amountMatch || !dateMatch) return {};

				// 승인일은 이미 지난 날짜다. 연초에 지난해 12월 승인 안내가 오면
				// MM/DD 파싱이 올해 12월로 떨어지므로 한 해를 뺀다.
				const approved = moment(`${dateMatch[1]}/${dateMatch[2]}`, 'MM/DD');
				if (approved.diff(moment(), 'days') > 180) {
					approved.subtract(1, 'year');
				}

				return {
					account: '생활비카드',
					transaction: {
						date: approved.format('YYYY-MM-DD'),
						amount: parseInt(amountMatch[1].replace(/[^0-9]/g, ''), 10) * -1,
						payee: '후불교통',
						category: '교통비',
						subcategory: '대중교통',
						memo: countMatch ? `${countMatch[1]}번` : undefined
					},
					options: {
						// 같은 승인일 건은 쌓지 않고 갱신한다. KB 와 계좌가 달라
						// _id 가 겹치지 않는다.
						dedupeKey: '후불교통',
						fixedCategory: true
					}
				};
			}

			// '13,050원 승인' / '13,050원 승인취소'
			// '누적금액 880,801원' 은 숫자로 시작하지 않아 걸리지 않는다.
			let amount = null;
			let status = null;
			lines.some((line) => {
				const m = line.match(/^([\d,]+)원\s*(.+)$/);
				if (!m) return false;
				amount = parseInt(m[1].replace(/[^0-9]/g, ''), 10);
				status = m[2].trim();
				return true;
			});

			// '일시불, 09/02 22:08' — 줄 구성이 달라질 수 있어 전문에서 찾는다.
			//
			// 취소 알림은 시각 없이 날짜만 온다 ('09/26'). 시각을 필수로 두면
			// 취소가 날짜를 못 찾아 통째로 파싱 실패로 떨어지고 ⚠️ 가 뜬다.
			const dateMatch = body.text.match(/(\d{2}\/\d{2})(?:\s+\d{1,2}:\d{2})?/);
			// 상호는 첫 줄이다.
			const payee = lines[0];

			if (!amount || !status || !dateMatch || !payee) return {};
			// 금액 줄이 첫 줄이면 상호가 없는 다른 형태다.
			if (/^[\d,]+원/.test(payee)) return {};

			// 취소는 원장을 건드리지 않는다. 어느 거래를 고쳐야 하는지 찾는 수고를
			// 덜어 주려고 후보만 알린다 — KB 취소와 같은 방식이다.
			//
			//   '(주)지앤미\n64,072원 취소완료\nLOCA LIKIT 2.0(7*2*)\n09/26'
			//
			// '승인취소' 는 배열 맨 앞 파서가 먼저 잡지만 '취소완료' 는 거기 걸리지
			// 않아 여기까지 온다.
			if (/취소/.test(status)) {
				// 이용일은 지난 날짜다. 연초에 지난해 12월 이용건 취소가 오면
				// MM/DD 파싱이 올해 12월로 떨어지므로 한 해를 뺀다.
				const used = moment(dateMatch[1], 'MM/DD');
				if (used.diff(moment(), 'days') > 180) {
					used.subtract(1, 'year');
				}

				return {
					options: {
						cancellation: {
							account: '생활비카드',
							merchant: payee,
							usedDate: used.format('YYYY-MM-DD'),
							amount,
							kind: status
						}
					}
				};
			}

			// 거절·한도초과처럼 애초에 원장에 없는 상태다. 취소 후보를 찾아 봐야
			// 나올 게 없으므로 조용히 버린다.
			if (status !== '승인') return { options: { ignored: `status:${status}` } };

			return {
				account: '생활비카드',
				transaction: {
					date: moment(dateMatch[1], 'MM/DD').format('YYYY-MM-DD'),
					amount: amount * -1,
					payee,
					category: '분류없음'
				}
			};
		}
	},
	{
		// iOS NH Pay. 급여계좌로 기록한다 — SMS 로 오는 같은 카드(6*4*)와 같다.
		//
		// 아직 줄바꿈으로 오는지 공백으로 오는지 확실하지 않아 둘 다 받는다.
		// 개행만 공백으로 바꾸면 두 형태가 같아진다 (KB국민카드에서 쓴 방식).
		//
		//   'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도'
		//   'NH카드6*4*승인 김*심 52,000원 일시불 08/28 12:03 최선도'
		//
		// 공백 전체를 정규화하지 않는 이유는 상호에 든 전각 공백이 뭉개지기
		// 때문이다. 상호가 마지막이고 공백이 들어갈 수 있어 뒤에서부터 최소
		// 일치시킨다.
		matcher: (body) => body.packageName.match(/^ios\.NHPay$/i),
		parser: (body) => {
			const line = body.text.replace(/\r?\n/g, ' ').trim();

			// 카드대금 납부 안내. 개별 승인은 이미 급여계좌에 기록돼 있어 대금 출금을
			// 또 적으면 두 번 센다. 파서가 몰라 ⚠️ 가 떴다 (2026-10-27 실측).
			//   '[농협카드] 김*심님 10/26 2,962,936원 카드대금 정상 납부(결제) 되었습니다.'
			if (/카드대금/.test(line) && /납부|결제/.test(line)) {
				return { options: { ignored: 'card-bill-paid' } };
			}

			// 해외 결제는 금액이 외화로 온다. 통화·금액만 읽어 넘기고, 저장 직전에 설정
			// 환율로 원화 환산한다 (addTransaction 의 foreignAmount). 원화만 읽던 동안
			// 실제 결제가 no-transaction 으로 빠졌다 (2026-11-01 실측).
			//   'NH카드6*4*해외승인\n김*심\nUSD 132.00 일시불\n11/01 15:20\naliexpress\n총누적290,906원'
			const overseas = line.match(
				/NH카드[0-9*]+해외(승인|취소)\s+\S+\s+([A-Z]{3})\s*([\d,]+(?:\.\d+)?)(?:\s+(?!\d{2}\/\d{2})\S+)*\s+(\d{2}\/\d{2})\s+\d{1,2}:\d{2}\s+(.+?)(?:\s+\S*누적[\d,]+원?)?\s*$/
			);
			if (overseas) {
				const [, kind, currency, foreignText, dateText, payee] = overseas;
				// 취소는 국내와 같이 거래를 만들지 않는다.
				if (kind !== '승인') return {};
				return {
					account: '급여계좌',
					transaction: {
						date: moment(dateText, 'MM/DD').format('YYYY-MM-DD'),
						payee,
						category: '분류없음'
					},
					options: {
						foreignAmount: { currency, amount: parseFloat(foreignText.replace(/,/g, '')) }
					}
				};
			}

			// 'NH카드<번호>승인|취소 <이름> <금액>원 [일시불] <MM/DD> <HH:mm> <상호> [총누적...]'
			//
			// 앞에 앱 이름 줄('NH농협카드')이 붙어 오므로 앞을 고정하지 않는다.
			// 상호가 마지막이고 공백이 들어갈 수 있어 뒤에서부터 최소 일치시킨다.
			// 누적 필드는 '총누적135,486원' 처럼 접두어가 붙어 오는 걸 실측했다 —
			// '누적' 리터럴만 떼면 상호에 '총누적135,486원' 이 그대로 붙는다.
			const m = line.match(
				/NH카드[0-9*]+(승인|취소)\s+\S+\s+([\d,]+)원(?:\s+(?!\d{2}\/\d{2})\S+)*\s+(\d{2}\/\d{2})\s+\d{1,2}:\d{2}\s+(.+?)(?:\s+\S*누적[\d,]+원?)?\s*$/
			);
			if (!m) return {};

			const [, kind, amountText, dateText, payee] = m;
			// 취소는 거래를 만들지 않는다 — 안드로이드 KB 파서 주석 참고.
			if (kind !== '승인') return {};

			return {
				account: '급여계좌',
				transaction: {
					date: moment(dateText, 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountText.replace(/[^0-9]/g, ''), 10) * -1,
					payee,
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.packageName.match(/com\.wooricard\.smartapp/i),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[0] && items[0].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: '급여계좌',
				transaction: {
					date: items[0] && moment(items[0].match(/\d{2}\.\d{2}/), 'MM.DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[1],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.packageName.match(/com\.kbankwith\.smartbank/i),
		parser: (body) => {
			const items = body.text.split(' ');
			let transaction = {};
			if (body.text.match(/케이뱅크/g)) {
				transaction = {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: items[6] && parseInt(items[6].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[10] ? `${items[9]} ${items[10]}` : items[9],
					category: '분류없음'
				};
			} else if (body.text.match(/체크승인/g)) {
				if (items[4] && items[4].match(/\d{2}\/\d{2}/)) {
					transaction = {
						date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
						amount: items[1] && parseInt(items[1].replace(/[^0-9]/g, ''), 10) * -1,
						payee: items[2],
						category: '분류없음'
					};
				} else if (items[5] && items[5].match(/\d{2}\/\d{2}/)) {
					transaction = {
						date: items[5] && moment(items[5], 'MM/DD').format('YYYY-MM-DD'),
						amount: items[1] && parseInt(items[1].replace(/[^0-9]/g, ''), 10) * -1,
						payee: `${items[2]} ${items[3]} `,
						category: '분류없음'
					};
				}
			}
			return { account: '생활비카드', transaction };
		}
	},
	{
		// 안드로이드 앱과 iOS 알림을 같이 받는다. 본문 형식이 같아 파서는 하나다.
		//   'You have a $209.64 charge on your American Express Card ending in
		//    91000 at HILTON GYEONGJU.'
		// iOS 쪽은 packageName 이 'ios.Amex' 로 와서 안드로이드 패키지명만 보던
		// 매처에 걸리지 않았고, 그대로 no-parser 로 떨어지고 있었다.
		//
		// 본문에 날짜가 없어 받은 시각으로 날짜를 정한다. 2026 하반기 한국 복귀 후로는
		// 한국에서 결제하므로 서울 날짜를 쓴다 — 미국 서부 시각으로 두면 한국 오전
		// 결제가 하루 전 날짜로 기록됐다(11/01 오전 결제가 10/31 로).
		matcher: (body) => body.packageName.match(/com\.americanexpress\.android\.acctsvcs\.us|^ios\.Amex$/i),
		parser: (body) => {
			const amountMatch = body.text.replace(/,/g, '').match(/-?\$[0-9]+[.]*[0-9]*/);
			const payeeMatch = body.text.match(/ at ([^;]+)/);

			if (!amountMatch || !payeeMatch) {
				return {};
			}

			return {
				account: 'BoA',
				transaction: {
					date: moment().tz('Asia/Seoul').format('YYYY-MM-DD'),
					amount: parseFloat(amountMatch[0].replace('$', '')) * -1,
					payee: payeeMatch[1].replace(/.$/, ''),
					category: '분류없음'
				}
			};
		}
	},
	{
		// 본문에 날짜가 없어 받은 시각으로 날짜를 정한다. Amex 와 같은 이유로 서울
		// 날짜를 쓴다 — 한국 복귀 후 미국 서부 시각으로 두면 한국 오전 결제가 하루
		// 전 날짜로 기록된다. 아래 iOS 파서도 같다.
		matcher: (body) => body.packageName.match(/com\.robinhood\.money/i),
		parser: (body) => {
			// 거래가 아닌 알림은 버리는 것을 명시한다. 그냥 빈 결과를 돌려주면
			// ⚠️ 가 떠서 진짜 파서 고장과 구분이 안 된다.
			if (body.title && isRobinhoodNonTransaction(body.title)) {
				return { options: { ignored: 'non-transaction' } };
			}

			const dollorMatch = body.text.replace(/,/g, '').match(/\$(\d+(?:\.\d+)?)/);
			let transaction = {};
			if (body.title && dollorMatch) {
				transaction = {
					date: moment().tz('Asia/Seoul').format('YYYY-MM-DD'),
					amount: dollorMatch[1] * -1,
					payee: body.title,
					category: '분류없음'
				};
			}
			return { account: 'BoA', transaction };
		}
	},
	{
		// 같은 Robinhood 인데 iOS 알림은 상호가 오는 자리가 다르다.
		//   안드로이드: title 'Metromile'  / text '$140.78 (+422 Points)'
		//   iOS:        title 'Banking'    / text 'Aliexpress\n$9.85 (+30 Points)'
		// iOS 는 title 이 앱 이름 'Banking' 으로 고정이라 상호로 쓸 수 없고, 안드로이드가
		// title 에 주던 값이 본문 첫 줄로 내려온다. 그래서 파서를 따로 둔다.
		//
		// packageName 이 'ios.Banking' 으로 와서 안드로이드 패키지명만 보던 매처에
		// 걸리지 않았고, 그대로 no-parser 로 떨어지고 있었다. iOS Amex 와 같은 일이다.
		matcher: (body) => body.packageName.match(/^ios\.Banking$/i),
		parser: (body) => {
			// 첫 줄이 안드로이드의 title 자리다. 거래가 아닌 알림은 같은 종류가
			// 오고 그 문구도 여기에 실리므로, 같은 목록을 첫 줄에 적용한다.
			//   'Upcoming payment\nYour upcoming payment of $400.83 is scheduled...'
			const firstLine = body.text.split('\n')[0].trim();
			if (isRobinhoodNonTransaction(firstLine)) {
				return { options: { ignored: 'non-transaction' } };
			}

			const dollorMatch = body.text.replace(/,/g, '').match(/\$(\d+(?:\.\d+)?)/);
			// 둘째 줄이 '$' 로 시작하는 것까지 본다. 첫 줄만 보면 '상호\n$금액' 형식이
			// 아닌 알림의 문구가 그대로 상호로 들어간다.
			const payeeMatch = body.text.match(/^(.+)\n\s*\$/);
			const payee = payeeMatch ? payeeMatch[1].trim() : '';
			let transaction = {};
			if (payee && dollorMatch) {
				transaction = {
					date: moment().tz('Asia/Seoul').format('YYYY-MM-DD'),
					amount: dollorMatch[1] * -1,
					payee,
					category: '분류없음'
				};
			}
			return { account: 'BoA', transaction };
		}
	},
	{
		matcher: (body) => body.packageName.match(/com\.usbank\.mobilebanking/i),
		parser: (body) => {
			const dollorMatch = body.text.replace(/,/g, '').match(/\$([0-9,]+(?:\.[0-9]{1,2})?)/);
			const payeeMatch = body.text.match(/2901\s*(.*?)\s*\$/);
			let transaction = {};
			if (dollorMatch && payeeMatch) {
				transaction = {
					date: moment().tz('America/Los_Angeles').format('YYYY-MM-DD'),
					amount: dollorMatch ? parseFloat(dollorMatch[1].replace(/,/g, '')) * -1 : null,
					payee: payeeMatch ? payeeMatch[1].trim() : null,
					category: '분류없음'
				};
			}
			return { account: 'BoA', transaction };
		}
	},
	{
		// 카카오톡으로 오는 삼성카드(신용) 이용 알림. 급여계좌로 기록한다 — 앱의
		// 삼성카드 계좌는 닫았고 남은 정기결제만 이 카드로 나간다 (2026-12-27 사용자 결정).
		//
		//   '삼성카드\n삼성카드 김*심님 전자상거래이용\n12/27 08:18 에스케이플래 7,500원'
		//
		// 같은 채널로 포인트 소멸 안내·광고도 오므로 '<MM/DD> <HH:mm> <상호> <금액>원'
		// 줄이 있을 때만 잡는다. 체크카드('삼성체크')는 아래 기존 파서(생활비카드)에 맡긴다.
		matcher: (body) => /^ios\.KakaoTalk\.SamsungCard$/i.test(body.packageName)
			&& !/삼성체크/.test(body.text)
			&& SAMSUNG_KAKAO_LINE.test(body.text),
		parser: (body) => {
			const m = body.text.match(SAMSUNG_KAKAO_LINE);
			if (!m) return {};
			const [, dateText, payee, amountText] = m;
			const amount = parseInt(amountText.replace(/[^0-9]/g, ''), 10);
			if (!amount) return {};

			// 상태는 금액 줄 앞에서 찾는다 ('전자상거래이용', '일시불승인', '승인취소' 등).
			const head = body.text.slice(0, m.index);
			if (/취소/.test(head)) {
				// 이용일은 지난 날짜다. 연초에 지난해 12월 이용건 취소가 오면 한 해를 뺀다.
				const used = moment(dateText, 'MM/DD');
				if (used.diff(moment(), 'days') > 180) used.subtract(1, 'year');
				return {
					options: {
						cancellation: {
							account: '급여계좌',
							merchant: payee.trim(),
							usedDate: used.format('YYYY-MM-DD'),
							amount,
							kind: '취소'
						}
					}
				};
			}
			// 거절·한도초과는 원장에 없는 거래다
			if (/거절|한도|불가/.test(head)) return { options: { ignored: 'declined' } };

			return {
				account: '급여계좌',
				transaction: {
					date: moment(dateText, 'MM/DD').format('YYYY-MM-DD'),
					amount: amount * -1,
					payee: payee.trim(),
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/삼성체크/g),
		parser: (body) => {
			const items = body.text.split('\n');
			return {
				account: '생활비카드',
				transaction: {
					date: items[3] && moment(items[3], 'MM/DD').format('YYYY-MM-DD'),
					amount: items[2] && parseInt(items[2].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[4],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/신한체크/g),
		parser: (body) => {
			const items = body.text.split(' ');
			return {
				account: '생활비카드',
				transaction: {
					date: items[2] && moment(items[2], 'MM/DD').format('YYYY-MM-DD'),
					amount: items[4] && parseInt(items[4].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[5],
					category: '분류없음'
				}
			};
		}
	},
	{
		// [Web발신] / 신한카드(5487)승인 김*심 17,500원(일시불)09/20 15:00 키다리식품 ( 누적41,290원
		//
		// 신한 체크카드 문자와는 형식이 다르다. 본문이 한 줄에 다 붙어 있고,
		// 금액 뒤 괄호가 결제 방식이라('일시불', '할부3개월') 공백 없이 날짜가
		// 이어진다. 줄/공백 인덱스로는 못 뜯어 정규식으로 한 번에 읽는다.
		//
		// 금액은 맨 앞의 것만 쓴다. 문장 끝 '누적41,290원' 을 잡으면 그 달 누적
		// 사용액이 한 건의 지출로 기록된다.
		//
		// 승인취소 문자도 이 매처에 걸리지만 배열 맨 앞 파서가 먼저 잡는다.
		matcher: (body) => body.text.match(/신한카드\([0-9*]+\)승인/g),
		parser: (body) => {
			const m = body.text.match(/신한카드\([0-9*]+\)승인\s*(?:\S+\s+)?([\d,]+)원\s*(?:\([^)]*\))?\s*(\d{2}\/\d{2})\s+\d{2}:\d{2}\s+(.+)/);
			if (!m) return {};

			return {
				account: '급여계좌',
				transaction: {
					date: moment(m[2], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(m[1].replace(/[^0-9]/g, ''), 10) * -1,
					// 상호 뒤에 그 달 누적 사용액이 붙어 온다. 여는 괄호가 붙기도
					// 하고('키다리식품 ( 누적41,290원') 안 붙기도 한다
					// ('화성시청 누적47,790원') — 괄호를 필수로 보면 후자에서
					// 누적액이 상호에 그대로 남는다.
					//
					// 상호 자체에 괄호가 들어가는 경우가 있어('（유）아웃백')
					// 괄호를 통째로 떼지 않고 누적 꼬리만 집어서 떼어 낸다.
					// KB·NH 처럼 '총누적' 같은 접두어가 붙어도 받는다.
					payee: m[3].replace(/\s*\(?\s*\S*누적\s*[\d,]+\s*원?[\s\S]*$/, '').trim(),
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/SC은행BC\(9528\)승인/g),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[3] && items[3].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: '급여계좌',
				transaction: {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[5],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/우리\(1912\)승인/g),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[3] && items[3].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: '급여계좌',
				transaction: {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[5],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/SC은행BC\(2314\)승인/g) || body.text.match(/SC제일BC\(2314\)승인/g),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[3] && items[3].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: '생활비카드',
				transaction: {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[5],
					category: '분류없음'
				}
			};
		}
	},
	{
		// [Web발신] / NH카드6*4*승인 / 김*심 / 52,000원 / 08/28 14:16 / 최선도
		//
		// SC은행BC·우리·현대카드와 같은 6줄 SMS 형식이라 인덱스가 그대로다.
		// 카드번호 마스킹이 '6*4*' 처럼 자리마다 달라서 숫자와 * 를 함께 받는다.
		// 즉시 인출되는 체크카드라 급여계좌로 기록한다 (본인 카드 관례).
		// 텍스트로 매칭하므로 ios.NHPay 알림까지 잡아 버린다. 그쪽은 [Web발신]
		// 줄이 없어 인덱스가 하나씩 밀리고, 전용 파서가 따로 있다.
		matcher: (body) =>
			!/^ios\./i.test(body.packageName || '')
			&& body.text.match(/NH카드[0-9*]*승인/g),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[3] && items[3].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: '급여계좌',
				transaction: {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[5],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/현대카드 승인/g),
		parser: (body) => {
			const items = body.text.split('\n');
			const amountMatch = items[3] && items[3].replace(/,/g, '').match(/\d{1,10}원/);
			if (!amountMatch) return {};
			return {
				account: '생활비카드',
				transaction: {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: parseInt(amountMatch[0].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[5],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/하나/g),
		parser: (body) => {
			const items = body.text.split(' ');
			let transaction = {};
			if (body.text.match(/체크/g)) {
				transaction = {
					date: items[4] && moment(items[4], 'MM/DD').format('YYYY-MM-DD'),
					amount: items[3] && parseInt(items[3].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[6],
					category: '분류없음'
				};
			} else if (body.text.match(/해외승인/g)) {
				// exclude oversea credit charge
			} else {
				transaction = {
					date: items[5] && moment(items[5], 'MM/DD').format('YYYY-MM-DD'),
					amount: items[3] && parseInt(items[3].replace(/[^0-9]/g, ''), 10) * -1,
					payee: items[7],
					category: '분류없음'
				};
			}
			return { account: '급여계좌', transaction };
		}
	},
	{
		matcher: (body) => body.text.match(/BofA/g),
		parser: (body) => {
			const items = body.text.split(', ');
			const amountMatch = items[0] && items[0].replace(/,/g, '').match(/\$?[0-9]+(\.[0-9][0-9])?$/);
			if (!amountMatch) return {};
			return {
				account: 'BoA',
				transaction: {
					date: items[3] && moment(items[3], 'MM/DD/YY').format('YYYY-MM-DD'),
					amount: parseFloat(amountMatch[0].replace('$', '')) * -1,
					payee: items[2],
					category: '분류없음'
				}
			};
		}
	},
	{
		matcher: (body) => body.text.match(/Chase Sapphire/g),
		parser: (body) => {
			const dateMatch = body.text.match(/(?<= on\s+).*?(?=\s+at)/gs);
			const amountMatch = body.text.replace(/,/g, '').match(/-?\$[0-9]+[.]*[0-9]*/);
			const payeeMatch = body.text.match(/(?<=with\s+).*?(?=\s+on)/gs);
			if (!amountMatch || !payeeMatch) return {};

			return {
				account: 'BoA',
				transaction: {
					date: dateMatch ? moment(dateMatch, 'MMM DD, YYYY').format('YYYY-MM-DD') : moment().tz('America/Los_Angeles').format('YYYY-MM-DD'),
					amount: parseFloat(amountMatch[0].replace('$', '')) * -1,
					payee: payeeMatch[0],
					category: '분류없음'
				}
			};
		}
	}
];

// 모든 알림을 남긴다. 앱을 가리지 않는 게 중요하다 — 예전에는 ios.* 만 남겼고,
// 그래서 거래가 기록됐는데도 어느 앱이 보낸 것인지, 어느 파서가 잡은 것인지
// 로그에서 전혀 알 수 없었다. packageName 을 모르면 매처를 고칠 수가 없다.
//
// 하루 수십 건이라 전부 남겨도 부담이 없고 logrotate 가 매일 정리한다.
//
// text 는 여러 줄이라 JSON.stringify 로 한 줄로 남긴다. 로그에서 grep 이 된다.
const logNotification = (stage, detail) => {
	console.log(`[notify] ${stage}`, JSON.stringify(detail));
};

// 광고 알림은 조용히 버린다. 거래로 파싱되지 않으면 ⚠️ 푸시를 보내는데,
// 카드사 광고는 하루에도 여러 번 와서 그게 다 알림으로 뜬다.
//
// 정보통신망법이 광고성 정보 맨 앞에 '(광고)' 를 붙이도록 정해 두었고 실측
// 알림도 그 형태다. 그래서 앱을 가리지 않고 이 표시 하나만 본다. SMS 로 오면
// 앞에 '[Web발신]' 이 붙는다.
//
// 맨 앞만 본다. 어디에 있든 걸러 버리면 거래 알림 뒤에 광고 문구가 붙어 오는
// 경우에 거래를 조용히 잃는다 — 가계부에서는 그게 더 나쁘다. 그런 형식을 실제로
// 본 적은 없고, 온다면 상호에 광고 문구가 붙어 기록되므로 파서에서 떼야 한다.
//
// 단, 첫 줄이 앱·카드사 이름뿐인 경우는 그 다음 줄을 맨 앞으로 본다. 카카오톡으로
// 오는 삼성카드는 '삼성카드\n(광고)[삼성카드] …' 형태라 걸러지지 않고 ⚠️ 가 떴다
// (2026-11-06). 이름 줄은 공백·숫자·기호 없는 짧은 한 단어로만 인정한다.
const isAdvertisement = (text) =>
	/^\s*(?:[가-힣A-Za-z]{2,10}[ \t]*\r?\n\s*)?(?:\[Web발신\]\s*)?\(광고\)/.test(text || '');

// 금액이 아예 없으면 거래일 수 없다.
//
// 카드사는 거래가 아닌 안내도 보낸다 ('행운박스 이용안내', '모바일교환권
// 보내드려요'). 광고 표시가 없어 (광고) 필터에 걸리지 않고, 파싱에 실패한
// 것으로 취급돼 ⚠️ 가 뜬다. 그러면 진짜 파서 고장과 구분이 안 된다.
//
// 문구 키워드를 하나씩 막는 대신 금액 유무로 가른다. 실측 문구를 전부
// 확인했는데 거래 알림에는 예외 없이 '원' 이나 '$' 가 있다.
//
// 판정을 넓게 잡아 둔 건 의도다 — 금액이 있다고 잘못 보면 ⚠️ 가 남을 뿐이고,
// 없다고 잘못 보면 거래를 조용히 잃는다.
//
// 단, 소수점 숫자 뒤에 '%' 가 오면 금리다. 2026-12-29 BoA 앱의 프로모션
// 'Get a boosted 5.25% APY for 90 days' 가 금액으로 판정돼 ⚠️ 가 떴다.
const hasMonetaryAmount = (text) =>
	/[\d,]+\s*원|[$￦€£]\s*[\d,]+|[\d,]+\.\d{2}(?!\d|\s*%)/.test(String(text || ''));

// 폰 자동화가 보내는 필드 이름이 'packagaName' 인 경우가 있다 (iOS Amex).
// 서버는 packageName 이 없다고 보고 본문을 통째로 버렸고, 거래가 조용히 사라졌다.
//
// 보내는 쪽을 고치는 게 맞지만 폰 설정은 서버 배포와 따로 움직인다. 오타 하나
// 때문에 거래를 잃는 것보다는 받아 주는 편이 낫다. 제대로 온 packageName 이
// 있으면 그쪽이 이긴다.
//
// 한글은 완성형(NFC)으로 맞춘다. iOS 가 가끔 자모로 분해된 형태(NFD)로 보낸다 —
// 2026-10-28 17:14 롯데카드 '22,500원 승인' 의 '원'이 U+C6D0 이 아니라
// U+110B U+116F U+11AB 로 와서, 화면에는 같아 보이는데 파서의 '원'·'승인' 과
// 금액 판정이 모두 빗나가 실제 결제가 no-amount 로 조용히 버려졌다. 받는 즉시
// 정규화하면 모든 파서에 한 번에 적용된다.
const toNFC = (value) => (typeof value === 'string' ? value.normalize('NFC') : value);

const normalizeBody = (body) => {
	if (!body) {
		return body;
	}
	const packageName = body.packageName || body.packagaName;
	return {
		...body,
		...(packageName ? { packageName } : {}),
		title: toNFC(body.title),
		text: toNFC(body.text)
	};
};

exports.addTransaction = async function (rawBody) {
	const body = normalizeBody(rawBody);

	// 가드보다 먼저 찍는다. 뒤에 두면 필드 이름이 다르거나 본문이 빈 요청이
	// 로그 한 줄 없이 끝나서, 요청이 아예 안 온 것과 구분되지 않는다.
	if (!body || !body.packageName || !body.text) {
		logNotification('rejected', { keys: body ? Object.keys(body) : null, body });
		return false;
	}

	logNotification('received', {
		packageName: body.packageName,
		title: body.title,
		text: body.text
	});

	// 파서 조회보다 앞에 둔다. 롯데카드 광고는 상호가 앞에 오는 형식과 겹쳐
	// parserIndex 4 까지 흘러가고 있었다.
	if (isAdvertisement(body.text)) {
		logNotification('skipped', { packageName: body.packageName, reason: 'advertisement' });
		return false;
	}

	if (isDuplicatedTransaction(body)) {
		logNotification('skipped', { packageName: body.packageName, reason: 'duplicated' });
		return false;
	}
	setLastTransaction(body);

	// 인덱스도 남긴다. 여러 파서가 같은 알림을 잡을 수 있고 (텍스트로 매칭하는
	// 파서가 여럿이다) 순서에 따라 승자가 달라지므로, 누가 잡았는지 알아야
	// 잘못 잡힌 경우를 추적할 수 있다.
	const parserIndex = parsers.findIndex((p) => p.matcher(body));
	const parser = parsers[parserIndex];

	if (!parser) {
		// 파서가 없어도 금액이 없으면 거래가 아니다 — 안내문이다. 카카오톡 삼성카드의
		// '포인트 소멸 예정 안내'(2026-12-18)가 'Failed to find parser' ⚠️ 를 띄웠다.
		// 아래 no-amount 와 같은 규칙이다.
		if (!hasMonetaryAmount(body.text)) {
			logNotification('skipped', { packageName: body.packageName, reason: 'no-amount', parserIndex });
			return false;
		}
		logNotification('no-parser', { packageName: body.packageName });
		await messaging.sendNotification('⚠️ Transaction', 'Failed to find parser', 'receipt');
		return false;
	}

	// options 는 저장 대상이 아닌 제어 값이다. transaction 안에 두면 지우는 걸
	// 잊는 순간 CouchDB 문서에 그대로 들어간다.
	const { account, transaction, options = {} } = parser.parser(body);

	// 취소 알림. 원장은 건드리지 않고 후보만 알린다 — 어느 거래를 고쳐야
	// 하는지 찾는 수고를 없애는 것이 목적이다.
	if (options.cancellation) {
		const cancel = options.cancellation;
		const { candidates, widened } = findCancelCandidates(
			await transactionService.getAllTransactions(),
			cancel
		);

		logNotification('skipped', {
			packageName: body.packageName,
			reason: 'cancellation',
			parserIndex,
			account: cancel.account,
			merchant: cancel.merchant,
			usedDate: cancel.usedDate,
			amount: cancel.amount,
			kind: cancel.kind,
			candidates: candidates.map((t) => ({ _id: t._id, amount: t.amount })),
			widened
		});

		await messaging.sendNotification(
			'🔁 취소 확인 필요',
			formatCancelNotice(cancel, candidates, widened),
			'receipt',
			'transactions'
		);
		return false;
	}

	// 이용대금 안내. 거래는 이미 승인 알림으로 들어와 있으므로 원장은
	// 건드리지 않고, 결제 예정일과 금액만 읽기 좋게 알린다.
	if (options.statement) {
		const statement = options.statement;

		logNotification('skipped', {
			packageName: body.packageName,
			reason: 'statement',
			parserIndex,
			account: statement.account,
			dueDate: statement.dueDate,
			amount: statement.amount,
			bank: statement.bank,
			baseDate: statement.baseDate
		});

		await messaging.sendNotification(
			'💳 결제 예정',
			formatStatementNotice(statement),
			'receipt'
		);
		return false;
	}

	// 파서가 형식은 읽었지만 기록할 게 없다고 판단한 알림. 형식이 안 맞아
	// 실패한 것과 달리 ⚠️ 를 띄우지 않는다 — 둘이 섞이면 진짜 파서 고장을
	// 로그에서 못 가려낸다. 이유는 로그로 남는다.
	if (options.ignored) {
		logNotification('skipped', {
			packageName: body.packageName,
			reason: options.ignored,
			parserIndex
		});
		return false;
	}

	// 원화 계좌에 외화 결제가 온 경우(해외승인). 설정 환율로 환산하고 원래 금액과
	// 환율을 메모에 남긴다 — 실제 청구 원화는 결제일 환율·해외 수수료로 조금 다르다.
	// 지금은 USD 만 환율이 있다. 그 밖의 통화는 금액 없이 두어 no-transaction(⚠️)으로 알린다.
	if (options.foreignAmount && transaction) {
		const { currency, amount } = options.foreignAmount;
		const rate = currency === 'USD' ? Number(await settingService.getExchangeRate()) : NaN;
		if (Number.isFinite(rate) && rate > 0 && Number.isFinite(amount)) {
			transaction.amount = -Math.round(amount * rate);
			transaction.memo = `${currency} ${amount.toFixed(2)} @${rate.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
		}
	}

	// 결제대금 인출 안내. 예고된 청구액이 실제로 빠져나간 통지다. 지출은 개별
	// 승인으로 이미 기록돼 있어 원장은 건드리지 않고 사실만 알린다.
	if (options.withdrawal) {
		const withdrawal = options.withdrawal;

		logNotification('skipped', {
			packageName: body.packageName,
			reason: 'withdrawal',
			parserIndex,
			account: withdrawal.account,
			date: withdrawal.date,
			amount: withdrawal.amount,
			billed: withdrawal.billed,
			month: withdrawal.month
		});

		await messaging.sendNotification(
			'💸 결제대금 출금',
			formatWithdrawalNotice(withdrawal),
			'receipt'
		);
		return false;
	}

	if (account && transaction && transaction.date && transaction.date !== 'Invalid date' && transaction.payee && transaction.amount) {
		const couchTransactions = await transactionService.getAllTransactions();

		// fixedCategory 면 자동 분류를 건너뛴다. 후불교통처럼 분류가 확정적인
		// 알림은 이력이나 Gemini 에 물을 이유가 없다 — findCategoryByPayee 는
		// 이력이 없으면 Gemini 답으로 파서의 분류를 덮어쓴다.
		const categorizedTransaction = options.fixedCategory
			? transaction
			: await findCategoryByPayee(couchTransactions, transaction);

		// dedupeKey 가 있으면 _id 를 그 값으로 정한다. 후불교통 청구 예정액처럼
		// 같은 건이 금액을 늘려 다시 오는 알림을 쌓지 않고 갱신하기 위한 것이다.
		// uuid 를 쓰면 알림이 올 때마다 별개의 지출이 된다.
		const { dedupeKey } = options;

		categorizedTransaction._id = dedupeKey
			? `${categorizedTransaction.date}:${account}:${dedupeKey}`
			: `${categorizedTransaction.date}:${account}:${uuidv1()}`;
		categorizedTransaction.accountId = (account === '급여계좌' || account === 'BoA') ? `account:Bank:${account}` : `account:CCard:${account}`;

		if (dedupeKey) {
			// 캐시는 CouchDB 를 실시간 복제한 것이라 _rev 가 현재 값이다.
			const existing = couchTransactions.find((t) => t._id === categorizedTransaction._id);
			if (existing) {
				categorizedTransaction._rev = existing._rev;
				// 사용자가 고친 분류는 남긴다 — 알림이 다시 올 때마다 되돌려
				// 놓으면 손으로 고칠 방법이 없어진다.
				categorizedTransaction.category = existing.category;
				categorizedTransaction.subcategory = existing.subcategory;
			}
		}

		await transactionService.addTransaction(categorizedTransaction);
		await notificationService.addNotification({
			_id: `${categorizedTransaction.date}:${uuidv1()}`,
			packageName: body.packageName,
			title: body.title,
			text: body.text,
			transaction: categorizedTransaction
		});

		logNotification('recorded', {
			packageName: body.packageName,
			parserIndex,
			accountId: categorizedTransaction.accountId,
			date: categorizedTransaction.date,
			amount: categorizedTransaction.amount,
			payee: categorizedTransaction.payee,
			category: categorizedTransaction.category,
			subcategory: categorizedTransaction.subcategory
		});

		await messaging.sendNotification('👍 Transaction', formatNotification(categorizedTransaction), 'receipt', 'transactions');

		// 하이패스 청구 합계 확인. 원장은 건드리지 않고 맞는지만 알린다.
		if (options.tollCheck) {
			const tollCheck = options.tollCheck;
			const result = checkTollBill(couchTransactions, tollCheck);

			logNotification('toll-check', {
				packageName: body.packageName,
				parserIndex,
				account: tollCheck.account,
				dueDate: tollCheck.dueDate,
				billedAmount: tollCheck.amount,
				billedCount: tollCheck.count,
				through: result.through,
				unbilledAmount: result.unbilledAmount,
				unbilledCount: result.tolls.length,
				matched: result.matched
			});

			if (result.matched) {
				await transactionService.updateTransactions(result.tolls
					.filter((t) => t.tollBilled !== tollCheck.dueDate)
					.map((t) => ({ ...t, tollBilled: tollCheck.dueDate })));
			}

			await messaging.sendNotification(
				result.matched ? '✅ 하이패스 청구 일치' : '⚠️ 하이패스 청구 불일치',
				formatTollCheckNotice(tollCheck, result),
				'receipt',
				'transactions'
			);
		}
		return true;
	}

	// 금액이 없는 알림은 거래가 아니다. 조용히 버린다 — ⚠️ 를 띄우면 진짜
	// 파서 고장과 섞인다. 파서를 지난 뒤에 보는 이유는, 먼저 걸러 버리면
	// 금액 없는 형식을 파싱하는 파서가 생겼을 때 막아 버리기 때문이다.
	if (!hasMonetaryAmount(body.text)) {
		logNotification('skipped', {
			packageName: body.packageName,
			reason: 'no-amount',
			parserIndex
		});
		return false;
	}

	// 취소나 결제일 안내처럼 거래가 아닌 알림도 여기로 온다. 파서가 일부러
	// 건너뛴 것인지 형식이 안 맞은 것인지는 바로 위 'received' 줄의 원문을 보고
	// 판단한다 — 두 경우 모두 파서가 빈 결과를 돌려주므로 여기서는 구분되지 않는다.
	logNotification('no-transaction', {
		packageName: body.packageName,
		parserIndex,
		account: account || null,
		transaction: transaction || null
	});

	await messaging.sendNotification('⚠️ Transaction', 'Failed to parse transaction', 'receipt');
	return false;
};

exports.getHistory = async function (size) {
	const history = await notificationService.listNotifications(size);
	return history;
};

if (process.env.NODE_ENV === 'test') {
	exports.reset = () => {
		model = undefined;
		_lastTransaction.packageName = '';
		_lastTransaction.text = '';
		_lastTransaction.date = new Date();
	};
}