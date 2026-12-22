// 평생계획 연도별 상세: 시트 행을 Cash flow·자산 차트와 같은 그룹으로 묶는다.
//
// 분류 규칙은 server/utils/spreadSheet.js 의 classify 와 같아야 한다 (차트 그룹 합계는 서버가,
// 항목 목록은 여기서 나눈다). 한쪽을 고치면 다른 쪽도 고칠 것.
//
// 대출 원금 상환은 지출(현금 유출)이지만 같은 금액만큼 부채가 줄어 순자산에는 영향이 없다.
// 소비와 섞이지 않게 '원금 상환' 그룹으로 따로 뺀다.
//   - '…(상환)' 행은 전액 원금이다.
//   - '…(원리금)' 행은 같은 이름의 '…(부채)' 자산 행이 전년보다 줄어든 만큼이 원금, 나머지가 이자다.

export const classifyPlannerItem = (section, label) => {
	const l = String(label || '');
	if (section === 'income') {
		if (/Salary|성과급|실업급여/.test(l)) return 'salary';
		if (/^(국민연금|공무원연금)$/.test(l)) return 'publicPension';
		if (/연금/.test(l)) return 'privatePension';
		if (/퇴직금/.test(l)) return 'lumpSum';
		return 'other';
	}
	if (section === 'expense') {
		if (/요양비/.test(l)) return 'care';
		if (/의료비/.test(l)) return 'medical';
		if (/학원비|대학/.test(l)) return 'education';
		if (/주택융자금|대출|할부/.test(l)) return 'debt';
		if (/세금|재산세|보험|기여금|교보생명/.test(l)) return 'taxIns';
		return 'living';
	}
	if (/부채|마이너스통장/.test(l)) return 'debt';
	if (/IRP|연금/.test(l)) return 'pension';
	return 'invest';
};

export const DETAIL_GROUPS = {
	income: [
		{ key: 'work', label: '근로·퇴직', hue: 'blue', from: ['salary', 'lumpSum', 'other'] },
		{ key: 'publicPension', label: '공적연금', hue: 'orange', from: ['publicPension'] },
		{ key: 'privatePension', label: '개인연금', hue: 'aqua', from: ['privatePension'] }
	],
	expense: [
		{ key: 'living', label: '생활비', hue: 'yellow', from: ['living'] },
		{ key: 'taxIns', label: '세금·보험', hue: 'magenta', from: ['taxIns'] },
		{ key: 'debt', label: '대출 이자', hue: 'green', from: ['debt'] },
		{ key: 'careEdu', label: '교육·의료·요양', hue: 'violet', from: ['education', 'medical', 'care'] },
		{ key: 'principal', label: '원금 상환', hue: null, from: ['principal'] }
	],
	assets: [
		{ key: 'invest', label: '투자', hue: 'blue', from: ['invest'] },
		{ key: 'pension', label: '연금', hue: 'aqua', from: ['pension'] },
		{ key: 'debt', label: '부채', hue: 'red', from: ['debt'] }
	]
};

const findValue = (list, label) => {
	const hit = (list || []).find(([l]) => l === label);
	return hit ? hit[1] : 0;
};

// 지출 행을 [label, value, key] 로. 원리금·상환은 이자/원금으로 나눈다.
const splitExpense = (expense, assets, prevAssets) => (expense || []).flatMap(([label, value]) => {
	const repay = /^(.*)\(상환\)$/.exec(label);
	if (repay) return [[`${repay[1]} 원금`, value, 'principal']];
	const pi = /^(.*)\(원리금\)$/.exec(label);
	if (pi && prevAssets) {
		const debtLabel = `${pi[1]}(부채)`;
		// 다 갚은 해에는 부채 행이 0 이라 목록에서 빠진다 → 0 으로 본다
		const paid = Math.abs(findValue(prevAssets, debtLabel)) - Math.abs(findValue(assets, debtLabel));
		const principal = Math.min(Math.max(paid, 0), Math.max(value, 0));
		const out = [];
		if (value - principal) out.push([`${pi[1]}(이자)`, value - principal, 'debt']);
		if (principal) out.push([`${pi[1]} 원금`, principal, 'principal']);
		return out;
	}
	return [[label, value, classifyPlannerItem('expense', label)]];
});

const group = (section, entries) => {
	const groups = DETAIL_GROUPS[section].map(g => {
		const items = entries.filter(([, , key]) => g.from.includes(key))
			.map(([label, value]) => [label, value])
			.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
		return { ...g, items, total: items.reduce((s, [, v]) => s + v, 0) };
	}).filter(g => g.items.length);
	return { total: entries.reduce((s, [, v]) => s + v, 0), groups };
};

/**
 * @param {object} raw     그해 플래너 데이터 ({ detail: { income, expense, assets } }, 명목값)
 * @param {object} prevRaw 전년 데이터 (없으면 원리금을 나누지 않는다)
 */
export const buildYearDetail = (raw, prevRaw) => {
	const detail = raw?.detail || {};
	const income = group('income', (detail.income || []).map(([l, v]) => [l, v, classifyPlannerItem('income', l)]));
	const expense = group('expense', splitExpense(detail.expense, detail.assets, prevRaw?.detail?.assets));
	const assets = group('assets', (detail.assets || []).map(([l, v]) => [l, v, classifyPlannerItem('assets', l)]));
	const principal = expense.groups.find(g => g.key === 'principal')?.total || 0;
	return { income, expense, assets, principal };
};

/**
 * 순자산 변화 분해 (명목값).
 *
 *   변화 = 전년 현금흐름 × 반영 비율 + 그해 원금 상환 + 나머지
 *
 * 시트는 투자자산에 '전년' 저축(적자)을 더하고, 대출 잔액은 '그해' 상환으로 줄인다. 그래서
 * 2036년 퇴직금은 2037년 자산에 나타난다. 올해에서 내년으로 넘어갈 때는 올해 남은 달만큼만
 * 반영한다 (시트의 IF(YEAR(TODAY())=…, (12-MONTH(TODAY()))/12, 1)).
 * 나머지는 시트에 따로 없는 투자수익을 역산한 값이라 세금·인출 효과도 섞인다.
 */
export const netWorthChange = ({ prevNet, net, prevFlow, principal, flowFactor = 1 }) => {
	if (prevNet == null) return null;
	const change = net - prevNet;
	const fromFlow = (prevFlow || 0) * flowFactor;
	return { change, fromFlow, principal: principal || 0, other: change - fromFlow - (principal || 0) };
};

// 올해 → 내년 전환에서 올해 현금흐름이 반영되는 비율. month 는 1~12.
export const firstYearFlowFactor = (month) => Math.max(0, 12 - month) / 12;
