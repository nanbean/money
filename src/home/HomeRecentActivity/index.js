import React, { useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import moment from 'moment';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

import SwapHorizIcon from '@mui/icons-material/SwapHoriz';

import useT from '../../hooks/useT';
import { sMono, fmtCurrencyFull } from '../../utils/designTokens';
import { cardSx, SectionHeader, pressableRowSx } from '../homeUi';
import { resolveCategoryIcon } from '../../utils/categoryIcon';
import { resolveCategoryColor } from '../../utils/categoryColor';
import { openTransactionInModal } from '../../actions/ui/form/bankTransaction';
import BankTransactionModal from '../../components/BankTransactionModal';
import { isInternalTransfer } from '../../utils/expense';

const isInvestmentTxn = (t) => !!(t.accountId && t.accountId.startsWith('account:Invst'));
const tint = (hex, alphaHex = '22') => `${hex}${alphaHex}`;

export default function HomeRecentActivity () {
	const T = useT();
	const dispatch = useDispatch();

	const allAccountsTransactions = useSelector((state) => state.allAccountsTransactions);
	const accountList = useSelector((state) => state.accountList);
	const { currency: displayCurrency = 'KRW', categoryIcons = {}, categoryColors = {} } = useSelector((state) => state.settings || {});

	const accountCurrencyMap = useMemo(() => {
		const map = {};
		(accountList || []).forEach(acc => { map[acc._id] = acc.currency || 'KRW'; });
		return map;
	}, [accountList]);

	const recent = useMemo(() => {
		// Investment transactions stay excluded; internal transfers come through
		// only on the outflow side (amount < 0) so each transfer pair shows once.
		// 원본 문서를 그대로 둔다 — 이 배열이 편집 모달로 넘어가 PouchDB 에 다시
		// 저장되므로, 표시용 필드를 섞으면 문서를 오염시킨다 (특히 '_' 로 시작하는
		// 필드는 CouchDB 예약어라 put 이 doc_validation 으로 거부된다).
		const list = (allAccountsTransactions || [])
			.filter(t => !isInvestmentTxn(t))
			.filter(t => !isInternalTransfer(t) || (Number(t.amount) || 0) < 0);
		return [...list]
			.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
			.slice(0, 8);
	}, [allAccountsTransactions]);

	const onClickRow = (t, idx) => () => {
		dispatch(openTransactionInModal({
			...t,
			date: t.date,
			// categoryList 항목은 '상위:하위' 결합 형식이므로 모달 Select가 값을
			// 매칭하려면 subcategory를 합쳐줘야 한다 (BankTransactions와 동일).
			category: t.category ? t.category + (t.subcategory ? `:${t.subcategory}` : '') : '',
			amount: t.amount,
			memo: t.memo,
			isEdit: true,
			index: idx
		}));
	};

	return (
		<Box sx={{
			...cardSx(T),
			padding: { xs: '16px', md: '20px' }
		}}>
			<SectionHeader title="Recent activity" ko="최근 활동" to="/transactions" T={T} sx={{ marginBottom: 1.5 }} />
			{recent.length === 0 && (
				<Typography sx={{ fontSize: 12, color: T.ink2, textAlign: 'center', py: 3 }}>
					No recent transactions
				</Typography>
			)}
			{recent.map((t, idx) => {
				const amt = Number(t.amount) || 0;
				const isTransfer = isInternalTransfer(t);
				const baseCat = (t.category || '').split(':')[0] || t.category || '';
				const Icon = isTransfer
					? SwapHorizIcon
					: resolveCategoryIcon(t.category, categoryIcons[baseCat]);
				const accentColor = isTransfer
					? T.ink2
					: resolveCategoryColor(t.category, categoryColors[baseCat]);
				const amountColor = isTransfer
					? T.ink2
					: amt > 0 ? T.pos : T.ink;
				const counterAccount = isTransfer
					? (t.category || '').replace(/^\[|\]$/g, '')
					: null;
				const currency = accountCurrencyMap[t.accountId] || t.currency || displayCurrency;
				return (
					<Box
						key={t._id || idx}
						onClick={onClickRow(t, idx)}
						sx={{
							display: 'grid',
							gridTemplateColumns: '36px 1fr auto',
							gap: 1.5,
							alignItems: 'center',
							padding: '10px 8px',
							marginX: '-8px',
							borderTop: idx === 0 ? 'none' : `1px solid ${T.rule}`,
							...pressableRowSx(T)
						}}
					>
						<Box sx={{
							width: 36,
							height: 36,
							borderRadius: '12px',
							background: tint(accentColor, '22'),
							color: accentColor,
							display: 'inline-flex',
							alignItems: 'center',
							justifyContent: 'center',
							flexShrink: 0
						}}>
							<Icon sx={{ fontSize: 16 }} />
						</Box>
						<Box sx={{ minWidth: 0 }}>
							<Typography sx={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: isTransfer ? T.ink : T.ink }}>
								{isTransfer
									? `Transfer · ${t.account || '—'} → ${counterAccount || '—'}`
									: (t.payee || baseCat || '—')}
							</Typography>
							<Typography sx={{ fontSize: 11, color: T.ink2 }}>
								{moment(t.date).format('MMM D')}{!isTransfer && ` · ${t.account || '—'}`}
							</Typography>
						</Box>
						<Typography sx={{ ...sMono, fontSize: 13, fontWeight: 600, color: amountColor }}>
							{!isTransfer && (amt > 0 ? '+' : amt < 0 ? '−' : '')}
							{fmtCurrencyFull(Math.abs(amt), currency)}
						</Typography>
					</Box>
				);
			})}
			<BankTransactionModal isEdit transactions={recent} />
		</Box>
	);
}
