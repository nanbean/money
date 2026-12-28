const config = require('../config');

const { GoogleSpreadsheet } = require('google-spreadsheet');
const moment = require('moment');
const { getExchangeRate } = require('../services/settingService');

// Initialize the sheet - doc ID is the long id in the sheets URL
const doc = new GoogleSpreadsheet(config.googleSpreadsheetDocId);

exports.getLifetimeFlowList = async (accounts) => {
	const resultData = [];
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
	const colIndex = [
		...alphabet.slice(1, alphabet.length),
		...alphabet.map((i, index) => 'A' + alphabet[index])
	];
	const endYear = 2072;
	const yearList = [];

	await doc.useServiceAccountAuth({
		client_email: config.key.client_email,
		private_key: config.key.private_key
	});

	await doc.loadInfo();

	const firstSheet = doc.sheetsByIndex[0];

	// A열 스캔으로 실제 데이터 마지막 행 동적 결정 후 B열 함께 로드
	const scanRow = 150;
	await firstSheet.loadCells([`A1:A${scanRow}`, `B1:B${scanRow}`]);
	const aColumnScan = Array(scanRow).fill().map((_, i) => firstSheet.getCellByA1(`A${i + 1}`).value);
	const maxRow = aColumnScan.reduce((last, v, i) => v !== null ? i + 1 : last, 0) + 5;

	const currentYear = firstSheet.getCellByA1('B1').value;
	const yearTotalLength = endYear - currentYear + 1;
	while (colIndex.length > yearTotalLength) {
		colIndex.pop();
	}
	for (let year = currentYear; year <= endYear; year++ ) {
		yearList.push(year);
	}

	// 스캔 데이터 재사용 (이미 로드됨)
	const aColumn = aColumnScan.slice(0, maxRow);
	const bColumn = Array(maxRow).fill().map((_, idx) => firstSheet.getCellByA1(`B${idx + 1}`).value);

	// 인덱스 계산
	const getIndex = (searchValue) => aColumn.findIndex(i => i === searchValue);
	const assetItemStartIndex = getIndex('지출') + 2;
	const assetItemEndIndex = getIndex('자산');
	const netAssetIndex = assetItemEndIndex + 1;
	const netAssetInflationIndex = netAssetIndex + 1;
	const withdrawStartIndex = getIndex('연금인출') + 1;
	const withdrawEndIndex = getIndex('수입');
	const expenseStartIndex = getIndex('수입') + 1;
	const expenseEndIndex = getIndex('지출') - 1;
	const reminderIndex = getIndex('수입-지출') + 1;
	const netFlowIndex = getIndex('수입-지출+저축') + 1;
	const savingStartIndex = netAssetInflationIndex + 1;
	const savingEndIndex = reminderIndex - 1;

	// 수익률 셀 참조 미리 계산
	const returnCells = {
		stock: `$A${bColumn.findIndex(i => i === '주식수익률') + 1}`,
		irp: `$A${bColumn.findIndex(i => i === 'IRP수익률') + 1}`,
		pensionSaving: `$A${bColumn.findIndex(i => i === '연금저축수익률') + 1}`,
		irpOEM: `$A${bColumn.findIndex(i => i === 'IRP오은미수익률') + 1}`,
		oemPensionSaving: `$A${bColumn.findIndex(i => i === '오은미연금저축수익률') + 1}`,
		houseSaving: `$A${bColumn.findIndex(i => i === '장마수익률') + 1}`
	};

	// 저축 및 지출 인덱스 미리 계산
	const indices = {
		irpSaving: getIndex('IRP저축') + 1,
		irpExpense: getIndex('IRP 연금') + 1,
		pensionSavingSaving: getIndex('연금저축저축') + 1,
		pensionSavingExpense: getIndex('연금저축연금') + 1,
		irpOEMSaving: getIndex('IRP오은미저축') + 1,
		irpOEMExpense: getIndex('IRP 오은미 연금') + 1,
		oemPensionSaving: getIndex('오은미연금저축저축') + 1,
		oemPensionSavingExpense: getIndex('오은미 연금저축 연금') + 1,
		houseSaving: getIndex('장마저축') + 1
	};

	// 필요한 범위를 개별적으로 로드 (B1: 연도 헤더 메모 포함)
	await firstSheet.loadCells([
		`B1:${colIndex[colIndex.length - 1]}1`,
		`B${expenseStartIndex}:${colIndex[colIndex.length - 1]}${expenseEndIndex}`,
		`B${assetItemStartIndex}:${colIndex[colIndex.length - 1]}${assetItemEndIndex}`,
		`B${netAssetIndex}:${colIndex[colIndex.length - 1]}${netAssetInflationIndex}`,
		`B${withdrawStartIndex}:${colIndex[colIndex.length - 1]}${withdrawEndIndex}`,
		`B${savingStartIndex}:${colIndex[colIndex.length - 1]}${savingEndIndex}`,
		`B${reminderIndex}:${colIndex[colIndex.length - 1]}${reminderIndex}`,
		`B${netFlowIndex}:${colIndex[colIndex.length - 1]}${netFlowIndex}`
	]);

	const monthGap = 12 - moment().month() - 1;
	const accountMap = accounts.reduce((acc, account) => {
		acc[account.name] = account;
		return acc;
	}, {});

	// 수익률 재정의 맵 (셀을 draft 모드로 설정한 경우 .value 읽기 불가 → 여기서 값 관리)
	const rateOverrides = {};

	// 계정별 처리 함수
	const processAccount = (accountName, type, returnCell, savingIndex, expenseIndex) => {
		const rowNumber = aColumn.findIndex(i => i === accountName) + 1;
		if (rowNumber <= 0) return;

		const accountItem = accountMap[accountName];
		if (!accountItem || accountItem.type !== type) return;

		firstSheet.getCellByA1(`B${rowNumber}`).value = accountItem.balance;
		const cellRef = returnCell.replace(/\$/g, '');
		const expect = rateOverrides[cellRef] ?? firstSheet.getCellByA1(cellRef).value;

		for (let j = 1; j < colIndex.length; j++) {
			const year = currentYear + j - 1;
			const isSecondYear = year === currentYear;
			const prevYear = firstSheet.getCellByA1(`${colIndex[j - 1]}${rowNumber}`)._draftData.value;
			const saving = savingIndex ? (firstSheet.getCellByA1(`${colIndex[j - 1]}${savingIndex}`).value || 0) : 0;
			const expense = expenseIndex ? (firstSheet.getCellByA1(`${colIndex[j]}${expenseIndex}`).value || 0) : 0;
			
			const factor = isSecondYear ? monthGap / 12 : 1;
			const result = prevYear +
				prevYear * expect * factor +
				saving * factor * (1 + expect * factor / 2) -
				expense;

			if (result === 0) {
				firstSheet.getCellByA1(`${colIndex[j]}${rowNumber}`).value = 0;
			} else {
				const factorExpr = `IF(YEAR(TODAY())=${colIndex[j]}$1-1,(12-MONTH(TODAY()))/12,1)`;
				const formula = `=${colIndex[j - 1]}${rowNumber}+${colIndex[j - 1]}${rowNumber}*(${returnCell}*${factorExpr})` +
					(savingIndex ? `+${colIndex[j - 1]}${savingIndex}*${factorExpr}*(1+${returnCell}*${factorExpr}/2)` : '') +
					(expenseIndex ? `-${colIndex[j]}${expenseIndex}` : '');

				firstSheet.getCellByA1(`${colIndex[j]}${rowNumber}`).formula = formula;
			}
		}
	};

	// 주식수익률은 시트의 값을 그대로 쓴다. 예전에는 여기서 매번 0.065 로 덮어써서
	// 시트에서 가정을 바꿔도 플래너를 열 때마다 되돌아갔다.

	// 계정 처리
	processAccount('키움증권', 'Invst', returnCells.stock, reminderIndex);
	processAccount('동양종금장마', 'Invst', returnCells.houseSaving, indices.houseSaving);
	processAccount('몬쁭스SK증권', 'Invst', returnCells.stock);
	processAccount('IRP', 'Invst', returnCells.irp, indices.irpSaving, indices.irpExpense);
	processAccount('연금저축', 'Invst', returnCells.pensionSaving, indices.pensionSavingSaving, indices.pensionSavingExpense);
	processAccount('IRP오은미', 'Invst', returnCells.irpOEM, indices.irpOEMSaving, indices.irpOEMExpense);
	processAccount('오은미연금저축', 'Invst', returnCells.oemPensionSaving, indices.oemPensionSaving, indices.oemPensionSavingExpense);

	// 연금 인출은 사람별 개시 연도 셀부터 시작한다. 예전에는 칸마다 수식이 있거나 0이 들어 있어
	// 시작 해가 칸 단위로 굳어 있었고, 손으로 고친 칸이 섞여 인출이 끊겼다 다시 시작하기도 했다.
	// 한 사람의 연 1,500만 한도는 IRP부터 채우고 남는 만큼 연금저축에서 꺼낸다. 끝나는 해는 잔액이 정한다.
	// (processAccount 가 위에서 이 행들의 값을 읽으므로 수식은 그 뒤에 쓴다.)
	const PENSION_CAP = 15000000;
	const pensionPlans = [
		{ startLabel: '김정심연금개시', irp: [indices.irpExpense, 'IRP', returnCells.irp], saving: [indices.pensionSavingExpense, '연금저축', returnCells.pensionSaving] },
		{ startLabel: '오은미연금개시', irp: [indices.irpOEMExpense, 'IRP오은미', returnCells.irpOEM], saving: [indices.oemPensionSavingExpense, '오은미연금저축', returnCells.oemPensionSaving] }
	];
	for (const plan of pensionPlans) {
		const startRow = bColumn.findIndex(i => i === plan.startLabel) + 1;
		const [irpRow, irpAccount, irpRate] = plan.irp;
		const [savingRow, savingAccount, savingRate] = plan.saving;
		const irpBalRow = getIndex(irpAccount) + 1;
		const savingBalRow = getIndex(savingAccount) + 1;
		if (startRow <= 0 || irpRow <= 0 || savingRow <= 0 || irpBalRow <= 0 || savingBalRow <= 0) continue;
		for (let j = 1; j < colIndex.length; j++) {
			const col = colIndex[j];
			const prev = colIndex[j - 1];
			const started = `${col}$1>=$A$${startRow}`;
			firstSheet.getCellByA1(`${col}${irpRow}`).formula =
				`=IF(${started},MAX(0,MIN(${PENSION_CAP},${prev}${irpBalRow}*(1+${irpRate}))),0)`;
			firstSheet.getCellByA1(`${col}${savingRow}`).formula =
				`=IF(${started},MAX(0,MIN(${PENSION_CAP}-${col}${irpRow},${prev}${savingBalRow}*(1+${savingRate}))),0)`;
		}
	}

	// 주택융자금 투자 (Snaptrade US 포트폴리오 현재값으로 B열 업데이트)
	const loanInvestRow          = getIndex('주택융자금(투자)') + 1;
	const loanDebtRow            = getIndex('주택융자금(부채)') + 1;
	const loanInterestExpenseRow = getIndex('주택융자금(이자)') + 1;
	const loanRepayRow           = getIndex('주택융자금(상환)') + 1;
	// 교직원공제회대출(2026-12-09)은 토지주택대출 일부를 갚은 돈이다. 행의 잔액 추이는 시트 수식(FV)이 계산한다.
	const teacherDebtRow         = getIndex('교직원공제회대출(부채)') + 1;
	let   loanRateRow            = bColumn.findIndex(i => i === '주택융자금이자') + 1;

	if (loanRateRow <= 0) {
		const emptyRow = bColumn.findIndex((v, i) => !v && i >= maxRow - 10) + 1;
		loanRateRow = emptyRow > 0 ? emptyRow : maxRow;
		firstSheet.getCellByA1(`A${loanRateRow}`).value = 0.0524;
		firstSheet.getCellByA1(`B${loanRateRow}`).value = '주택융자금이자';
		rateOverrides[`A${loanRateRow}`] = 0.0524;
	}
	const loanRateRef = `$A${loanRateRow}`;

	// 부채 행 B열(현재 잔액)을 장부의 대출 계좌 잔액으로 맞춘다. 상환할 때마다 시트를 손으로
	// 고치지 않도록. 계좌가 없거나 이름이 바뀌면 시트 값을 그대로 둔다.
	const syncDebt = (row, accountName) => {
		if (row <= 0) return;
		const account = accountMap[accountName];
		if (!account || account.type !== 'Oth L' || typeof account.balance !== 'number' || isNaN(account.balance)) return;
		firstSheet.getCellByA1(`B${row}`).value = Math.min(0, account.balance);
	};
	syncDebt(loanDebtRow, '토지주택대출');
	syncDebt(teacherDebtRow, '교직원공제회대출');

	// 주택융자금 상환 원금(A열, B열 라벨 '주택융자금원금'). 상환 행이 이 값을 10년에 나눠 갚는다.
	// 예전에는 상환 수식이 $B$67(첫 해 잔액)을 봤는데, 새해에 B열을 지우면 #REF! 가 나서
	// A열로 옮겼다(2026-12-28). B67 이 위 syncDebt 로 장부를 따라가던 동작을 잃지 않도록
	// 상환이 시작되기 전에는 이 칸도 장부 잔액으로 맞춘다(중도상환 반영). 상환이 시작된
	// 뒤에는 고정한다 — 줄어든 잔액을 다시 10으로 나누면 상환액이 해마다 바뀐다.
	const principalRow = bColumn.findIndex(i => i === '주택융자금원금') + 1;
	if (principalRow > 0 && loanRepayRow > 0) {
		const loanAccount = accountMap['토지주택대출'];
		const firstYearRepay = firstSheet.getCellByA1(`B${loanRepayRow}`).value;
		const repayStarted = typeof firstYearRepay === 'number' && firstYearRepay !== 0;
		if (!repayStarted && loanAccount && loanAccount.type === 'Oth L'
			&& typeof loanAccount.balance === 'number' && !isNaN(loanAccount.balance)) {
			firstSheet.getCellByA1(`A${principalRow}`).value = Math.min(0, loanAccount.balance);
		}
	}

	// 주택융자금(투자) B열: USStock 계좌 현재 잔액으로 업데이트
	if (loanInvestRow > 0) {
		const usStockAccount = accounts.find(a => a.name === 'USStock');
		if (usStockAccount) {
			try {
				let balance = usStockAccount.balance;
				if (usStockAccount.currency === 'USD') {
					const exchangeRate = await getExchangeRate();
					balance = Math.round(balance * exchangeRate);
				}
				if (!isNaN(balance) && balance > 0) {
					firstSheet.getCellByA1(`B${loanInvestRow}`).value = balance;
					console.log(`[loanInvest] USStock 잔액: ${balance.toLocaleString()}`);
				} else {
					console.warn(`[loanInvest] USStock 잔액 비정상(${balance}), B열 유지`);
				}
			} catch (err) {
				console.error('[loanInvest] USStock 업데이트 실패, B열 현재가 유지:', err.message);
			}
		}
	}

	// 주택융자금(투자): 수익률로 성장, 상환액은 지출(수입-지출)로 처리되므로 여기서 차감 안 함.
	// 적자 인출분은 아래 키움증권 cascade 에서 같은 해에 빼도록 수식을 다시 쓴다
	// (키움증권 수식이 만들어진 뒤라야 그해 부족분을 알 수 있다). 여기서는 cascade 가
	// 건너뛰는 경우를 위한 기본값 — 성장만.
	if (loanInvestRow > 0) {
		for (let j = 1; j < colIndex.length; j++) {
			const factorExpr   = `IF(YEAR(TODAY())=${colIndex[j]}$1-1,(12-MONTH(TODAY()))/12,1)`;
			const prevRef      = `${colIndex[j-1]}${loanInvestRow}`;
			firstSheet.getCellByA1(`${colIndex[j]}${loanInvestRow}`).formula =
				`=MAX(0,${prevRef}+${prevRef}*(${returnCells.stock}*${factorExpr}))`;
		}
	}

	// 주택융자금(부채): 상환액만큼 감소 (이자는 지출 항목으로 별도 처리)
	if (loanDebtRow > 0 && loanRepayRow > 0) {
		for (let j = 1; j < colIndex.length; j++) {
			const prevRef  = `${colIndex[j-1]}${loanDebtRow}`;
			const repayRef = `${colIndex[j]}${loanRepayRow}`;
			firstSheet.getCellByA1(`${colIndex[j]}${loanDebtRow}`).formula =
				`=MIN(0,${prevRef}+${repayRef})`;
		}
	}

	// 주택융자금(이자): 부채잔액 × 이자율 → 연간 지출 (factor 없이 전체 연도 기준)
	if (loanInterestExpenseRow > 0 && loanDebtRow > 0) {
		firstSheet.getCellByA1(`B${loanInterestExpenseRow}`).formula =
			`=-B${loanDebtRow}*${loanRateRef}`;
		for (let j = 1; j < colIndex.length; j++) {
			firstSheet.getCellByA1(`${colIndex[j]}${loanInterestExpenseRow}`).formula =
				`=-${colIndex[j-1]}${loanDebtRow}*${loanRateRef}`;
		}
	}

	// A. 키움증권 ↔ 마이너스통장 cascade
	const minusLoanRow = getIndex('마이너스통장') + 1;  // 주택융자금 섹션에서도 참조
	let minusRateRow = bColumn.findIndex(i => i === '마이너스통장이자') + 1;
	// 마이너스통장 이자율 행이 없으면 빈 행에 생성
	if (minusRateRow <= 0) {
		const emptyRow = bColumn.findIndex(i => !i) + 1;
		minusRateRow = emptyRow > 0 ? emptyRow : maxRow;
		firstSheet.getCellByA1(`A${minusRateRow}`).value = 0.05;
		firstSheet.getCellByA1(`B${minusRateRow}`).value = '마이너스통장이자';
		rateOverrides[`A${minusRateRow}`] = 0.05;
	}
	const minusRateRef = `$A${minusRateRow}`;

	// 투자가 바닥난 뒤의 적자는 마이너스통장보다 먼저 연금저축에서 꺼낸다(배우자 계좌부터).
	// 한도(연 1,500만)를 넘기면 그해 그 사람의 연금 전체가 종합 세율(16.5%)로 과세되므로,
	// 꺼낸 돈의 16.5%와 정규 인출분의 세율 차이(종합 세율 - 기존 세금행)를 함께 뺀다.
	const pensionTaxRateRow = bColumn.findIndex(i => i === 'IRP연금 종합 세율') + 1;
	const pensionFallbacks = pensionTaxRateRow > 0 ? [
		{ account: '오은미연금저축', withdrawRows: [indices.irpOEMExpense, indices.oemPensionSavingExpense], taxRow: getIndex('오은미연금세금') + 1 },
		{ account: '연금저축', withdrawRows: [indices.irpExpense, indices.pensionSavingExpense], taxRow: getIndex('김정심연금세금') + 1 }
	].map(p => ({ ...p, row: getIndex(p.account) + 1 }))
		.filter(p => p.row > 0 && p.taxRow > 0 && p.withdrawRows.every(r => r > 0)) : [];
	const pensionTaxRef = `$A${pensionTaxRateRow}`;

	const kiwoomRow = aColumn.findIndex(i => i === '키움증권') + 1;
	if (kiwoomRow > 0 && minusLoanRow > 0) {
		firstSheet.getCellByA1(`B${minusLoanRow}`).value = 0;
		for (let j = 1; j < colIndex.length; j++) {
			const kiwoomCell = firstSheet.getCellByA1(`${colIndex[j]}${kiwoomRow}`);
			const minusCell = firstSheet.getCellByA1(`${colIndex[j]}${minusLoanRow}`);
			const kiwoomFormula = kiwoomCell._draftData?.value;
			if (!kiwoomFormula) continue;
			const factorExpr = `IF(YEAR(TODAY())=${colIndex[j]}$1-1,(12-MONTH(TODAY()))/12,1)`;
			const kiwoomBody   = kiwoomFormula.replace(/^=/, '');
			const prevMinusRef = `${colIndex[j - 1]}${minusLoanRow}`;
			// 투자 인출 전 잔액 = 키움증권 자연값 + 대출잔액*(1+이자율*factor)
			const preDrawExpr = `${kiwoomBody}+${prevMinusRef}*(1+${minusRateRef}*${factorExpr})`;
			let availableExpr = preDrawExpr;
			if (loanInvestRow > 0 && loanDebtRow > 0) {
				// 적자는 그해 바로 주택융자금(투자)에서 꺼내 메운다. 예전에는 일단 마이너스통장을
				// 쓰고 다음 해에 투자 잉여로 갚아서, 투자 자산이 10억을 넘는 해에도 매년 빚이
				// 남아 보였다. 투자 전액을 꺼낼 수 있다. 한도를 레버리지 잉여(투자+부채)로 묶으면
				// 투자가 부채보다 적은 해에 투자를 두고 연금저축을 16.5% 세금으로 먼저 꺼냈다.
				const prevInvRef = `${colIndex[j-1]}${loanInvestRow}`;
				const drawExpr = `MIN(MAX(0,${prevInvRef}),MAX(0,-(${preDrawExpr})))`;
				availableExpr += `+${drawExpr}`;
				firstSheet.getCellByA1(`${colIndex[j]}${loanInvestRow}`).formula =
					`=MAX(0,${prevInvRef}+${prevInvRef}*(${returnCells.stock}*${factorExpr})-${drawExpr})`;
			}
			const col = colIndex[j];
			for (const p of pensionFallbacks) {
				const pensionCell = firstSheet.getCellByA1(`${col}${p.row}`);
				const raw = pensionCell._draftData?.value;
				const baseBody = typeof raw === 'string' ? raw.replace(/^=/, '') : String(raw || 0);
				const incExpr = `((${p.withdrawRows.map(r => `${col}${r}`).join('+')})*${pensionTaxRef}-${col}${p.taxRow})`;
				const needExpr = `MAX(0,-(${availableExpr}))`;
				const grossExpr = `IF(${needExpr}>0,MIN(MAX(0,${baseBody}),(${needExpr}+${incExpr})/(1-${pensionTaxRef})),0)`;
				pensionCell.formula = `=${baseBody}-${grossExpr}`;
				// 꺼낸 금액 = 기본 잔액 - 새 잔액 (같은 식을 다시 펼치지 않도록 셀을 참조)
				const drawnExpr = `(${baseBody}-${col}${p.row})`;
				availableExpr += `+IF(${drawnExpr}>0,${drawnExpr}*(1-${pensionTaxRef})-${incExpr},0)`;
			}
			kiwoomCell.formula = `=MAX(0,${availableExpr})`;
			minusCell.formula = `=MIN(0,${availableExpr})`;
		}
	}

	// 이벤트 및 netFlow 수집 (saveUpdatedCells 전, 로드된 셀에서 읽기)
	const events = [];

	// `!` 로 시작하는 노트는 단순 정보(코멘트)로 취급해 events 로 저장하지 않음
	const isInformational = (note) => typeof note === 'string' && note.trimStart().startsWith('!');

	const scanSection = (startRow, endRow, type) => {
		let found = 0;
		let skipped = 0;
		for (let row = startRow; row <= endRow; row++) {
			const rowLabel = aColumn[row - 1] || '';
			for (let j = 0; j < colIndex.length; j++) {
				try {
					const cell = firstSheet.getCellByA1(`${colIndex[j]}${row}`);
					if (cell && cell.note) {
						if (isInformational(cell.note)) {
							skipped++;
							continue;
						}
						events.push({ year: yearList[j], label: cell.note, type, row: rowLabel });
						found++;
					}
				} catch (e) { /* 셀 접근 실패 무시 */ }
			}
		}
		console.log(`[events] ${type} section (rows ${startRow}-${endRow}): ${found} notes found${skipped ? `, ${skipped} info-only skipped` : ''}`);
	};

	// 연도 헤더(row 1) 메모 → type: 'year'
	for (let j = 0; j < colIndex.length; j++) {
		try {
			const cell = firstSheet.getCellByA1(`${colIndex[j]}1`);
			if (cell && cell.note && !isInformational(cell.note)) {
				events.push({ year: yearList[j], label: cell.note, type: 'year' });
			}
		} catch (e) { /* 무시 */ }
	}
	console.log(`[events] year row: ${events.length} notes found`);

	// 실제 지출 항목 영역 메모 (수입 ~ 지출 사이) → type: 'expense'
	scanSection(expenseStartIndex, expenseEndIndex, 'expense');

	// 자산 항목 영역 메모 (지출 ~ 자산 사이) → type: 'expense'
	scanSection(assetItemStartIndex, assetItemEndIndex, 'expense');

	// 저축 영역 메모 → type: 'income' (savingStartIndex ~ savingEndIndex)
	scanSection(savingStartIndex, savingEndIndex, 'income');

	// 수입(연금인출) 영역 메모 → type: 'income' (endIndex 포함, <= 사용)
	scanSection(withdrawStartIndex, withdrawEndIndex, 'income');

	console.log(`[events] total ${events.length} events`);

	// 한 번에 모든 셀 저장
	await firstSheet.saveUpdatedCells();

	// 저장 뒤의 계산 결과를 다시 읽는다. 예전에는 netFlow 를 저장 전에 읽어서 한 번 늦은 값이었다.
	const lastCol = colIndex[colIndex.length - 1];
	firstSheet.resetLocalCache(true);
	await firstSheet.loadCells([`A1:${lastCol}${maxRow}`]);
	const cellValue = (a1) => firstSheet.getCellByA1(a1).value;
	const num = (a1) => {
		const v = cellValue(a1);
		return typeof v === 'number' && Number.isFinite(v) ? v : 0;
	};

	const flowList = colIndex.map(col => cellValue(`${col}${netAssetIndex}`));
	const flowInflationList = colIndex.map(col => cellValue(`${col}${netAssetInflationIndex}`));
	const netFlowList = colIndex.map(col => cellValue(`${col}${netFlowIndex}`));

	// 수입·지출·자산 합계 행의 SUM 수식에서 그 합계에 들어가는 행을 읽는다
	// (행을 끼워 넣어도 수식은 시트가 고쳐 주므로 행 번호를 코드에 박지 않는다).
	const rowsInSum = (row) => {
		const formula = firstSheet.getCellByA1(`C${row}`).formula || '';
		const rows = new Set();
		for (const m of formula.matchAll(/[A-Z]+(\d+)(?::[A-Z]+(\d+))?/g)) {
			const from = Number(m[1]);
			const to = m[2] ? Number(m[2]) : from;
			for (let r = from; r <= to; r++) rows.add(r);
		}
		return [...rows].filter(r => aColumn[r - 1]);
	};
	const classify = {
		income: (label) => {
			if (/Salary|성과급|실업급여/.test(label)) return 'salary';
			if (/^(국민연금|공무원연금)$/.test(label)) return 'publicPension';
			if (/연금/.test(label)) return 'privatePension';
			if (/퇴직금/.test(label)) return 'lumpSum';
			return 'other';
		},
		expense: (label) => {
			if (/요양비/.test(label)) return 'care';
			if (/의료비/.test(label)) return 'medical';
			if (/학원비|대학/.test(label)) return 'education';
			if (/주택융자금|대출|할부/.test(label)) return 'debt';
			if (/세금|재산세|보험|기여금|교보생명/.test(label)) return 'taxIns';
			return 'living';
		},
		assets: (label) => {
			if (/부채|마이너스통장/.test(label)) return 'debt';
			if (/IRP|연금/.test(label)) return 'pension';
			return 'invest';
		}
	};
	const sections = {
		income: rowsInSum(getIndex('수입') + 1),
		expense: rowsInSum(getIndex('지출') + 1),
		assets: rowsInSum(netAssetIndex)
	};

	const paramValue = (label) => {
		const row = bColumn.findIndex(i => i === label) + 1;
		const v = row > 0 ? cellValue(`A${row}`) : null;
		return typeof v === 'number' ? v : null;
	};
	const inflation = paramValue('물가상승률') ?? 0;
	const assumptions = {
		inflation,
		stockReturn: paramValue('주식세전수익률'),
		stockReturnAfterTax: paramValue('주식수익률'),
		pensionReturn: paramValue('IRP수익률'),
		loanRate: paramValue('주택융자금이자'),
		teacherLoanRate: paramValue('교직원공제회대출이자'),
		pensionStarts: bColumn
			.map((label, i) => ({ label, year: cellValue(`A${i + 1}`) }))
			.filter(p => typeof p.label === 'string' && p.label.endsWith('연금개시') && typeof p.year === 'number')
			.map(p => ({ person: p.label.replace(/연금개시$/, ''), year: p.year }))
	};

	yearList.forEach((year, i) => {
		const col = colIndex[i];
		const groups = { income: {}, expense: {}, assets: {} };
		const detail = { income: [], expense: [], assets: [] };
		for (const [section, rows] of Object.entries(sections)) {
			for (const row of rows) {
				const label = aColumn[row - 1];
				const v = num(`${col}${row}`);
				if (!v) continue;
				const key = classify[section](label);
				groups[section][key] = (groups[section][key] || 0) + v;
				detail[section].push([label, Math.round(v)]);
			}
		}
		resultData.push({
			year,
			// amount 는 현재가치(물가 반영), amountInflation 은 명목값이다(이름이 거꾸로지만 화면이 이 키를 쓴다)
			amount: flowInflationList[i],
			amountInflation: flowList[i],
			netFlow: netFlowList[i] || 0,
			deflator: Math.pow(1 + inflation, year - currentYear),
			income: groups.income,
			expense: groups.expense,
			assets: groups.assets,
			detail
		});
	});

	console.log('Last: ', flowList[colIndex.length - 1]);
	console.log('cells updated');

	return { data: resultData, events, assumptions };
};
// 연금 개시 연도 셀(김정심연금개시·오은미연금개시)을 바꿔 가며 2072년 자산이 더 커지는
// 조합으로 옮긴다. 시세가 바뀌면 최적 연도도 움직이는데, 사람이
// 기억해서 다시 맞추기 어렵다. 셀 두 개만 바꾸면 시트가 다시 계산하므로 한 번에 2초 남짓, 전체 1~2분이다.
// 조금 나아지는 정도(MIN_GAIN 이하)로는 옮기지 않는다 — 시세 잡음에 연도가 오락가락하지 않게.
const PENSION_START_BOUNDS = { 김정심연금개시: [2033, 2048], 오은미연금개시: [2037, 2050] };
const PENSION_START_MIN_GAIN = 5000000;
const PENSION_START_MAX_EVALS = 70;

exports.optimizePensionStart = async () => {
	await doc.useServiceAccountAuth({
		client_email: config.key.client_email,
		private_key: config.key.private_key
	});
	await doc.loadInfo();
	const sheet = doc.sheetsByIndex[0];
	await sheet.loadCells('B1:B150');
	const labels = Object.keys(PENSION_START_BOUNDS);
	const rows = labels.map(label => {
		for (let r = 1; r <= 150; r++) if (sheet.getCellByA1(`B${r}`).value === label) return r;
		return 0;
	});
	if (rows.some(r => r <= 0)) return { skipped: 'start-year cells not found' };
	const endCell = 'AV74';
	const ranges = [...rows.map(r => `A${r}`), endCell];

	const read = async () => {
		sheet.resetLocalCache(true);
		await sheet.loadCells(ranges);
	};
	await read();
	const original = rows.map(r => sheet.getCellByA1(`A${r}`).value);
	if (original.some(v => typeof v !== 'number')) return { skipped: 'start-year cells are not numbers' };

	const cache = new Map();
	let evals = 0;
	const evaluate = async (years) => {
		const key = years.join('/');
		if (cache.has(key)) return cache.get(key);
		rows.forEach((r, i) => { sheet.getCellByA1(`A${r}`).value = years[i]; });
		await sheet.saveUpdatedCells();
		await read();
		const value = sheet.getCellByA1(endCell).value;
		evals++;
		cache.set(key, value);
		return value;
	};

	let best = original;
	let bestValue = await evaluate(best);
	const startValue = bestValue;
	// 한 사람씩 전 구간을 훑는다(다른 사람 연도는 고정). 한 해씩만 옮기면 국소 최적에 갇혔다
	// (2043/2045 에서 출발해 2044/2044 에 멈췄는데 2043/2041 이 더 컸다).
	for (let round = 0; round < 2; round++) {
		let moved = false;
		for (let i = 0; i < best.length; i++) {
			const [lo, hi] = PENSION_START_BOUNDS[labels[i]];
			let candidate = null;
			let candidateValue = bestValue;
			for (let year = lo; year <= hi && evals < PENSION_START_MAX_EVALS; year++) {
				const next = [...best];
				next[i] = year;
				const value = await evaluate(next);
				if (value > candidateValue) { candidate = next; candidateValue = value; }
			}
			if (candidate && candidateValue - bestValue > PENSION_START_MIN_GAIN) {
				best = candidate;
				bestValue = candidateValue;
				moved = true;
			}
		}
		if (!moved) break;
	}

	// 마지막으로 계산한 조합이 아니라 고른 조합을 남긴다
	rows.forEach((r, i) => { sheet.getCellByA1(`A${r}`).value = best[i]; });
	await sheet.saveUpdatedCells();
	const changed = best.some((v, i) => v !== original[i]);
	return { changed, from: original, to: best, before: startValue, after: bestValue, evals };
};
