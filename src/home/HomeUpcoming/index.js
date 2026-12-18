import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import moment from 'moment';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import useT from '../../hooks/useT';
import { sDisplay, sMono, labelStyle, fmtCurrency, fmtCurrencyFull } from '../../utils/designTokens';
import { openTransactionInModal } from '../../actions/ui/form/bankTransaction';
import { isInternalTransferCategory } from '../../utils/expense';
import { isPaymentStarted } from '../../setting/PaymentList/paymentPaid';

const isPaidFromTransactions = (payment, allAccountsTransactions) => {
	if (!allAccountsTransactions || !allAccountsTransactions.length) return false;
	const interval = payment.interval || 1;
	const startYearMonth = moment().subtract(interval - 1, 'months').format('YYYY-MM');
	const thisYearMonth = moment().format('YYYY-MM');
	return allAccountsTransactions.some(i => {
		if (payment.account === i.account && payment.payee === i.payee && payment.category === i.category) {
			if (!payment.subcategory || payment.subcategory === i.subcategory) {
				const ym = moment(i.date).format('YYYY-MM');
				if (ym >= startYearMonth && ym <= thisYearMonth) return true;
			}
		}
		return false;
	});
};

export default function HomeUpcoming () {
	const T = useT();
	const lab = labelStyle(T);
	const dispatch = useDispatch();

	const allAccountsTransactions = useSelector((state) => state.allAccountsTransactions);
	const { paymentList = [], exchangeRate, currency = 'KRW' } = useSelector((state) => state.settings || {});

	const { items, totals } = useMemo(() => {
		const validRate = (typeof exchangeRate === 'number' && exchangeRate > 0) ? exchangeRate : 1;
		const filtered = (paymentList || []).filter(p => p.valid && isPaymentStarted(p) && !isPaidFromTransactions(p, allAccountsTransactions));
		filtered.sort((a, b) => a.day - b.day);
		// 계좌 간 이체([계좌명] 카테고리)는 돈이 나가는 게 아니라 옮겨지는 것이라 지출과 따로 합산한다.
		const totals = filtered.reduce((acc, p) => {
			const krw = p.currency === 'USD' ? p.amount * validRate : p.amount;
			if (isInternalTransferCategory(p.category)) acc.transfer += krw;
			else acc.expense += krw;
			return acc;
		}, { expense: 0, transfer: 0 });
		return { items: filtered, totals };
	}, [paymentList, allAccountsTransactions, exchangeRate]);

	const monthAbbrev = moment().format('MMM').toUpperCase();
	const today = moment().date();

	// 데스크톱(3칸)에서는 목록만 스크롤된다. 아래에 더 있으면 끝을 흐리게 해서 알린다.
	const scrollRef = useRef(null);
	const [moreBelow, setMoreBelow] = useState(false);
	const updateMoreBelow = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
	}, []);
	useEffect(() => {
		updateMoreBelow();
		const el = scrollRef.current;
		if (!el || typeof ResizeObserver === 'undefined') return undefined;
		const ro = new ResizeObserver(updateMoreBelow);
		ro.observe(el);
		return () => ro.disconnect();
	}, [items, updateMoreBelow]);

	const onClick = (i, idx) => () => {
		dispatch(openTransactionInModal({
			account: i.account,
			accountId: i.accountId,
			date: moment().date(i.day).format('YYYY-MM-DD'),
			payee: i.payee,
			category: i.category + (i.subcategory ? `:${i.subcategory}` : ''),
			amount: i.amount,
			memo: i.memo,
			isEdit: false,
			index: idx
		}));
	};

	return (
		<Box sx={{
			background: T.surf,
			border: `1px solid ${T.rule}`,
			borderRadius: '16px',
			padding: { xs: '16px', md: '20px' },
			color: T.ink,
			minHeight: 180,
			display: 'flex',
			flexDirection: 'column'
		}}>
			<Stack direction="row" alignItems="center">
				<Typography sx={lab}>
					Upcoming · 예정
					{items.length > 0 && (
						<Box component="span" sx={{ ml: 0.75, color: T.ink2, fontWeight: 500 }}>{items.length}건</Box>
					)}
				</Typography>
			</Stack>
			{items.length > 0 && (
				<Stack direction="row" spacing={1.25} sx={{ ...sMono, fontSize: 11, color: T.ink2, whiteSpace: 'nowrap', mt: 0.5 }}>
					{totals.expense !== 0 && (
						<Box component="span">지출 <Box component="span" sx={{ color: T.ink, fontWeight: 600 }}>{fmtCurrency(totals.expense, currency)}</Box></Box>
					)}
					{totals.transfer !== 0 && (
						<Box component="span">이체 <Box component="span" sx={{ color: T.ink, fontWeight: 600 }}>{fmtCurrency(totals.transfer, currency)}</Box></Box>
					)}
				</Stack>
			)}
			{/* md 이상: 절대 위치 스크롤 영역이라 줄 높이에 영향을 주지 않고 옆 카드 높이에 맞춰진다.
			    xs: 한 칸이라 그냥 모두 펼친다(중첩 스크롤 방지). */}
			<Box sx={{
				mt: 1.75,
				position: 'relative',
				flex: { md: '1 1 auto' },
				minHeight: { md: 180 }
			}}>
				<Box
					ref={scrollRef}
					onScroll={updateMoreBelow}
					data-testid="upcoming-list"
					sx={{
						position: { md: 'absolute' },
						inset: { md: 0 },
						overflowY: { md: 'auto' },
						overscrollBehavior: 'contain',
						// Reports 표와 같은 얇고 흐린 스크롤바
						scrollbarWidth: 'thin',
						scrollbarColor: 'rgba(128, 128, 128, 0.3) transparent',
						'&::-webkit-scrollbar': { width: 8 },
						'&::-webkit-scrollbar-track': { background: 'transparent' },
						'&::-webkit-scrollbar-thumb': {
							background: 'rgba(128, 128, 128, 0.28)',
							borderRadius: '4px',
							border: '2px solid transparent',
							backgroundClip: 'content-box'
						},
						'&::-webkit-scrollbar-thumb:hover': {
							background: 'rgba(128, 128, 128, 0.55)',
							backgroundClip: 'content-box'
						},
						maskImage: { md: moreBelow ? 'linear-gradient(to bottom, #000 calc(100% - 32px), transparent)' : 'none' },
						WebkitMaskImage: { md: moreBelow ? 'linear-gradient(to bottom, #000 calc(100% - 32px), transparent)' : 'none' }
					}}
				>
					{items.length === 0 && (
						<Typography sx={{ fontSize: 12, color: T.ink2, textAlign: 'center', py: 3 }}>
							No upcoming payments
						</Typography>
					)}
					{items.map((p, idx) => {
						const overdue = p.day < today;
						return (
							<Box
								key={`${p.account}-${p.payee}-${idx}`}
								onClick={onClick(p, idx)}
								sx={{
									display: 'grid',
									gridTemplateColumns: '40px 1fr auto',
									alignItems: 'center',
									gap: 1.5,
									padding: '10px 0',
									borderTop: idx === 0 ? 'none' : `1px solid ${T.rule}`,
									cursor: 'pointer',
									'&:hover': { background: T.surf2 }
								}}
							>
								<Box title={overdue ? '날짜 지남 · 미납' : undefined} sx={{
									width: 36,
									height: 40,
									background: overdue ? T.negBg : T.acc.bg,
									color: overdue ? T.neg : T.acc.deep,
									borderRadius: '8px',
									display: 'flex',
									flexDirection: 'column',
									alignItems: 'center',
									justifyContent: 'center',
									fontWeight: 700
								}}>
									<Box component="span" sx={{ fontSize: 9, fontWeight: 600, opacity: 0.7 }}>{monthAbbrev}</Box>
									<Box component="span" sx={{ ...sDisplay, fontSize: 16, lineHeight: 1 }}>{p.day}</Box>
								</Box>
								<Box sx={{ minWidth: 0 }}>
									<Typography sx={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
										{p.payee}
									</Typography>
									<Typography sx={{ fontSize: 11, color: T.ink2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
										{p.account}
									</Typography>
								</Box>
								<Typography sx={{ ...sMono, fontSize: 13, fontWeight: 600 }}>
									{fmtCurrencyFull(p.amount, p.currency || currency)}
								</Typography>
							</Box>
						);
					})}
				</Box>
			</Box>
		</Box>
	);
}
