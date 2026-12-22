import React, { useMemo } from 'react';
import { useSelector } from 'react-redux';
import moment from 'moment';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import useT from '../../hooks/useT';
import { sDisplay, sMono, labelStyle, fmtCurrency } from '../../utils/designTokens';
import { NON_EXPENSE_CATEGORY, NON_INCOME_CATEGORY } from '../../constants';
import { flattenTransactionRows, isLivingExpenseExempt } from '../../utils/expense';
import { projectMonthEnd, buildSpendProfile, projectRecurringRemaining } from '../../utils/monthProjection';


export default function HomeCashFlow () {
	const T = useT();
	const lab = labelStyle(T);

	const accountList = useSelector((state) => state.accountList);
	const allAccountsTransactions = useSelector((state) => state.allAccountsTransactions);
	const { exchangeRate, currency = 'KRW', livingExpenseExempt = [] } = useSelector((state) => state.settings || {});

	const cf = useMemo(() => {
		const todayM = moment();
		const monthStart = todayM.clone().startOf('month').format('YYYY-MM-DD');
		const monthEnd = todayM.clone().endOf('month').format('YYYY-MM-DD');
		const accountMap = new Map((accountList || []).map(a => [a._id, a]));
		const conv = (t) => {
			const acc = accountMap.get(t.accountId);
			const txCur = acc?.currency || 'KRW';
			const abs = Math.abs(t.amount);
			if (txCur === currency) return abs;
			return currency === 'KRW' ? abs * exchangeRate : abs / exchangeRate;
		};
		const sum = (rows) => rows.reduce((s, t) => s + conv(t), 0);

		// 현금 흐름 행: Expense 리포트(Sankey)와 같은 정의 — Bank/CCard/Cash 계좌, 이체·대출 원금·
		// 투자현금 제외, 분할 거래는 항목별로. '실제수입아님'(차량 매각 등)과 '실제지출아님'은
		// 돈이 들어오고 나가도 수입·지출이 아니므로 뺀다.
		const rowsBetween = (from, to) => flattenTransactionRows((allAccountsTransactions || []).filter(t =>
			t.date >= from && t.date <= to
		));
		const isIncome = (t) => t.amount > 0 && t.category !== NON_INCOME_CATEGORY;
		const isOutflow = (t) => t.amount < 0 && t.category !== NON_EXPENSE_CATEGORY;
		// Living expense = budget-relevant outflows only. Mirrors Spending's
		// isExpenseTx (livingExpenseOnly=true): drop uncategorized rows and
		// match livingExpenseExempt against `category:subcategory`.
		const isLivingExpense = (t) => isOutflow(t) && !!t.category && !isLivingExpenseExempt(t, livingExpenseExempt);

		const monthRows = rowsBetween(monthStart, monthEnd);
		const income = sum(monthRows.filter(isIncome));
		const outflow = sum(monthRows.filter(isOutflow));
		const livingExpense = sum(monthRows.filter(isLivingExpense));

		// 생활비 월말 예상 (Spending 과 같은 식, monthProjection): 작년 같은 달 × 물가를
		// 최근 12개월 지출 패턴으로 남은 몫만큼 더한다.
		const lastYearLivingExp = sum(rowsBetween(
			todayM.clone().subtract(1, 'year').startOf('month').format('YYYY-MM-DD'),
			todayM.clone().subtract(1, 'year').endOf('month').format('YYYY-MM-DD')
		).filter(isLivingExpense));
		const profileStart = todayM.clone().subtract(12, 'months').startOf('month').format('YYYY-MM-DD');
		const historyRows = (allAccountsTransactions || []).length
			? flattenTransactionRows(allAccountsTransactions.filter(t => t.date >= profileStart && t.date < monthStart))
			: [];
		const profile = buildSpendProfile(historyRows.filter(isLivingExpense), conv, todayM.toDate());
		const budget = Math.max(livingExpense, projectMonthEnd(livingExpense, lastYearLivingExp, todayM.toDate(), profile));

		// 아직 안 들어온 월급, 아직 안 나간 정기 지출(보험료·대출 이자처럼 생활비가 아닌 것).
		// 생활비는 위 예상에 이미 남은 몫이 들어 있어 여기서는 뺀다. 월급의 공제처럼 분할된
		// 거래는 거래 단위(실수령 순액)로 본다 — projectRecurringRemaining 주석 참고.
		const isFixedOutflow = (t) => isOutflow(t) && !isLivingExpense(t);
		const toEvents = (txns) => txns.map((tx) => {
			const rows = flattenTransactionRows([tx]).filter(r => isIncome(r) || isFixedOutflow(r));
			if (!rows.length) return null;
			const amount = rows.reduce((s, r) => s + Math.sign(r.amount) * conv(r), 0);
			return { date: tx.date, accountId: tx.accountId, payee: tx.payee, category: tx.category, subcategory: tx.subcategory, amount };
		}).filter(Boolean);
		const txnsBetween = (from, to) => (allAccountsTransactions || []).filter(t => t.date >= from && t.date <= to);
		const pending = projectRecurringRemaining(
			toEvents(txnsBetween(profileStart, todayM.clone().subtract(1, 'month').endOf('month').format('YYYY-MM-DD'))),
			toEvents(txnsBetween(monthStart, monthEnd)),
			(e) => e.amount,
			todayM.toDate()
		);
		const pendingIncome = pending.items.filter(i => i.amount > 0);
		const pendingOut = pending.items.filter(i => i.amount < 0).reduce((s, i) => s - i.amount, 0);

		const expectedIncome = income + pendingIncome.reduce((s, i) => s + i.amount, 0);
		const expectedOutflow = outflow + (budget - livingExpense) + pendingOut;
		return {
			income,
			outflow,
			livingExpense,
			budget,
			expectedIncome,
			expectedOutflow,
			pendingIncomeItems: pendingIncome,
			monthLabel: todayM.format('MMMM'),
			daysIn: todayM.date()
		};
	}, [allAccountsTransactions, accountList, exchangeRate, currency, livingExpenseExempt]);

	// 큰 숫자는 월말 예상. 월급이 17·25일 무렵에 나뉘어 들어와서 '지금까지' 값은 날짜에 따라
	// 크게 흔들리고 월말이 되어야 의미가 생긴다.
	const net = cf.expectedIncome - cf.expectedOutflow;
	const netSoFar = cf.income - cf.outflow;
	const netColor = net >= 0 ? T.pos : T.neg;
	const signed = (v) => `${v >= 0 ? '+' : '−'}${fmtCurrency(Math.abs(v), currency)}`;
	const incomePct = cf.expectedIncome > 0 ? Math.min(100, (cf.income / cf.expectedIncome) * 100) : 0;
	const expensePct = cf.budget > 0 ? Math.min(100, (cf.livingExpense / cf.budget) * 100) : 0;
	const pendingTitle = cf.pendingIncomeItems.length
		? `들어올 예정: ${cf.pendingIncomeItems.map(i => `${i.payee} ${fmtCurrency(i.amount, currency)}`).join(', ')}`
		: undefined;

	return (
		<Box sx={{
			background: T.surf,
			border: `1px solid ${T.rule}`,
			borderRadius: '16px',
			padding: { xs: '16px', md: '20px' },
			color: T.ink,
			minHeight: 180
		}}>
			<Stack direction="row" justifyContent="space-between" alignItems="center">
				<Typography sx={lab}>{cf.monthLabel} cash flow · 현금 흐름</Typography>
				<Typography sx={{ fontSize: 11, color: T.ink2 }}>{cf.daysIn} days in</Typography>
			</Stack>
			<Stack direction="row" alignItems="baseline" spacing={1} sx={{ mt: 1.75 }}>
				<Typography sx={{ ...sDisplay, fontSize: { xs: 28, md: 36 }, fontWeight: 700, color: netColor }}>
					{signed(net)}
				</Typography>
				<Typography sx={{ fontSize: 13, color: T.ink2 }}>{net >= 0 ? 'net saved' : 'net spent'} · 월말 예상</Typography>
			</Stack>
			<Typography sx={{ ...sMono, fontSize: 11, color: T.ink2, mt: 0.25 }}>
				지금까지 {signed(netSoFar)}
			</Typography>
			<Box sx={{ mt: 2 }}>
				<Stack direction="row" justifyContent="space-between" sx={{ fontSize: 12, mb: '6px' }} title={pendingTitle}>
					<Typography sx={{ fontSize: 12, color: T.ink2 }}>Income of {fmtCurrency(cf.expectedIncome, currency)} expected</Typography>
					<Typography sx={{ ...sMono, fontSize: 12, fontWeight: 600 }}>{fmtCurrency(cf.income, currency)}</Typography>
				</Stack>
				<Box sx={{ height: 8, background: T.dark ? T.rule : '#fff', borderRadius: '4px', overflow: 'hidden' }}>
					<Box sx={{ height: '100%', background: T.pos, width: `${incomePct}%` }}/>
				</Box>
				<Stack direction="row" justifyContent="space-between" sx={{ fontSize: 12, mt: 1.5, mb: '6px' }}>
					<Typography sx={{ fontSize: 12, color: T.ink2 }}>Spent of {fmtCurrency(cf.budget, currency)} projection</Typography>
					<Typography sx={{ ...sMono, fontSize: 12, fontWeight: 600 }}>{fmtCurrency(cf.livingExpense, currency)}</Typography>
				</Stack>
				<Box sx={{ height: 8, background: T.dark ? T.rule : '#fff', borderRadius: '4px', overflow: 'hidden' }}>
					<Box sx={{ height: '100%', background: T.neg, width: `${expensePct}%` }}/>
				</Box>
			</Box>
		</Box>
	);
}
