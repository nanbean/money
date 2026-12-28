import React, { useEffect, useMemo, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';

import RefreshOutlinedIcon from '@mui/icons-material/RefreshOutlined';
import FavoriteBorderOutlinedIcon from '@mui/icons-material/FavoriteBorderOutlined';

import useT from '../../hooks/useT';
import useCountUp from '../../hooks/useCountUp';
import useMobile from '../../hooks/useMobile';
import { HomeCompactHeader } from '../HomeTopBar';
import { sDisplay, sMono, fmtCurrency, colorFor } from '../../utils/designTokens';
import {
	calcSavingsScore,
	calcInvestmentScore,
	calcEmergencyScore,
	calcDebtScore,
	healthGrade,
	toDisplay
} from '../FinancialHealthScore/utils';
import { getNetWorthFlowAction } from '../../actions/couchdbReportActions';
import { updateInvestmentPriceAction } from '../../actions/priceActions';
import { makeIsInvestmentCash } from '../../utils/investmentCash';

const groupBalance = (accountList, predicate, exchangeRate, currency) => {
	// 투자현금은 타입이 Bank 라 따로 걸러야 한다. 판정은 cashAccountId 링크로 한다.
	const isInvCash = makeIsInvestmentCash(accountList);

	return accountList
		.filter(a => !a.closed && !isInvCash(a) && predicate(a))
		.reduce((sum, a) => sum + toDisplay(a, exchangeRate, currency), 0);
};

function Stat ({ label, value, delta, deltaColor, T, divider }) {
	const dividerColor = T.dark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.18)';
	return (
		<Box sx={{
			// Stat is shown in 4-col row on md+, but wraps to 2x2 on mobile.
			// Dividers/paddingLeft only make sense on the horizontal row layout —
			// disable them on xs so the bottom-row left item doesn't appear shifted.
			borderLeft: { xs: 'none', md: divider ? `1px solid ${dividerColor}` : 'none' },
			paddingLeft: { xs: 0, md: divider ? '24px' : 0 },
			minWidth: 0
		}}>
			<Typography sx={{
				fontSize: 11,
				color: T.dark ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.7)',
				textTransform: 'uppercase',
				letterSpacing: '0.08em',
				fontWeight: 500
			}}>
				{label}
			</Typography>
			<Typography sx={{
				...sDisplay,
				fontSize: { xs: 18, md: 24 },
				fontWeight: 600,
				color: '#fff',
				marginTop: '8px',
				whiteSpace: 'nowrap',
				overflow: 'hidden',
				textOverflow: 'ellipsis'
			}}>
				{value ?? <Skeleton variant="rounded" sx={{ bgcolor: 'rgba(255,255,255,0.14)' }} width="80%" height="1em" />}
			</Typography>
			{delta && (
				<Typography sx={{ fontSize: 11, color: deltaColor, marginTop: '4px', fontWeight: 500 }}>
					{delta}
				</Typography>
			)}
		</Box>
	);
}

const grade = (score) => healthGrade(score).label;

export default function HomeHero () {
	const dispatch = useDispatch();
	const T = useT();

	const accountList = useSelector((state) => state.accountList);
	const allAccountsTransactions = useSelector((state) => state.allAccountsTransactions);
	const netWorthFlow = useSelector((state) => state.netWorthFlow);
	const username = useSelector((state) => state.username);
	const { exchangeRate, currency = 'KRW' } = useSelector((state) => state.settings || {});

	useEffect(() => {
		if (!netWorthFlow || netWorthFlow.length === 0) {
			dispatch(getNetWorthFlowAction());
		}
	}, [dispatch, netWorthFlow]);

	const breakdown = useMemo(() => {
		if (!accountList || accountList.length === 0) {
			return { netWorth: 0, liquid: 0, invest: 0, realEstate: 0, liabilities: 0 };
		}
		const liquid = groupBalance(
			accountList,
			a => a.type === 'Bank' || a.type === 'Cash' || a.type === 'CCard',
			exchangeRate,
			currency
		);
		const invest = groupBalance(accountList, a => a.type === 'Invst', exchangeRate, currency);
		const realEstate = groupBalance(accountList, a => a.type === 'Oth A', exchangeRate, currency);
		const liabilities = groupBalance(accountList, a => a.type === 'Oth L', exchangeRate, currency);
		const netWorth = liquid + invest + realEstate + liabilities;
		return { netWorth, liquid, invest, realEstate, liabilities };
	}, [accountList, exchangeRate, currency]);

	const monthDelta = useMemo(() => {
		if (!netWorthFlow || netWorthFlow.length < 2) return null;
		const latest = netWorthFlow[netWorthFlow.length - 1];
		const prev = netWorthFlow[netWorthFlow.length - 2];
		if (!latest || !prev || !latest.netWorth) return null;
		const conv = (n) => currency === 'USD' ? n / exchangeRate : n;
		const diff = conv(latest.netWorth) - conv(prev.netWorth);
		const pct = prev.netWorth ? (diff / Math.abs(prev.netWorth)) * 100 : 0;
		return { diff, pct };
	}, [netWorthFlow, currency, exchangeRate]);

	const score = useMemo(() => {
		if (!accountList || accountList.length === 0) return 0;
		return (
			calcSavingsScore(allAccountsTransactions || [], accountList, exchangeRate, currency) +
			calcInvestmentScore(accountList, exchangeRate, currency) +
			calcEmergencyScore(accountList, allAccountsTransactions || [], exchangeRate, currency) +
			calcDebtScore(accountList, exchangeRate, currency)
		);
	}, [accountList, allAccountsTransactions, exchangeRate, currency]);

	const onRefresh = () => username && dispatch(updateInvestmentPriceAction());

	const loaded = Boolean(accountList && accountList.length);
	const netWorthShown = useCountUp(breakdown.netWorth);
	const isMobile = useMobile();
	const netWorthRef = useRef(null);

	const heroBg = T.dark
		? 'linear-gradient(135deg, #15151c 0%, #1d1d26 100%)'
		: `linear-gradient(135deg, ${T.acc.hero} 0%, ${T.acc.deep} 100%)`;
	const heroInk = '#ffffff';
	const heroDim = T.dark ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.7)';

	return (
		<Box sx={{
			position: 'relative',
			overflow: 'hidden',
			background: heroBg,
			borderRadius: { xs: '16px', md: '24px' },
			padding: { xs: '24px', md: '40px' },
			color: heroInk,
			marginBottom: '20px'
		}}>
			<Box sx={{
				position: 'absolute',
				top: -100,
				right: -100,
				width: 400,
				height: 400,
				borderRadius: '50%',
				background: `radial-gradient(circle, ${T.acc.bright}55 0%, transparent 70%)`,
				pointerEvents: 'none'
			}}/>

			{/* 모바일: 스크롤해서 순자산 숫자가 가려지면 위 유리 헤더에 띄운다 */}
			{isMobile && loaded && (
				<HomeCompactHeader watchRef={netWorthRef} label="Net worth" ko="순자산" value={fmtCurrency(breakdown.netWorth, currency)} T={T} />
			)}
			<Box sx={{ position: 'relative' }}>
				{/* Top row: label + Refresh button always inline at top-right */}
				<Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ marginBottom: { xs: '10px', md: '14px' } }}>
					<Typography sx={{
						fontSize: 12,
						color: heroDim,
						textTransform: 'uppercase',
						letterSpacing: '0.08em',
						fontWeight: 500,
						minWidth: 0,
						overflow: 'hidden',
						textOverflow: 'ellipsis',
						whiteSpace: 'nowrap'
					}}>
						Net worth · 순자산
					</Typography>
					<Button
						onClick={onRefresh}
						disabled={!username}
						startIcon={<RefreshOutlinedIcon sx={{ fontSize: { xs: 14, md: 16 } }} />}
						sx={{
							// 모바일은 맨 위에서 당겨 새로고침한다
							display: { xs: 'none', md: 'inline-flex' },
							background: T.acc.bright,
							color: T.acc.deep,
							border: 'none',
							borderRadius: '999px',
							padding: { xs: '5px 12px', md: '8px 18px' },
							fontSize: { xs: 11, md: 13 },
							fontWeight: 700,
							textTransform: 'none',
							flexShrink: 0,
							minWidth: 0,
							'&:hover': { background: T.acc.bright, opacity: 0.9 },
							'&.Mui-disabled': { background: 'rgba(255,255,255,0.12)', color: heroDim }
						}}
					>
						<Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>Refresh prices</Box>
						<Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>Refresh</Box>
					</Button>
				</Stack>

				{/* Big net worth number */}
				<Typography ref={netWorthRef} sx={{
					...sDisplay,
					fontSize: { xs: 40, sm: 56, md: 72 },
					fontWeight: 700,
					lineHeight: 1,
					color: heroInk
				}}>
					{loaded
						? fmtCurrency(netWorthShown, currency)
						: <Skeleton variant="rounded" sx={{ bgcolor: 'rgba(255,255,255,0.14)', borderRadius: '10px' }} width="70%" height="1em" />}
				</Typography>

				{/* Stat chips — uniform height for clean wrap on mobile */}
				<Stack direction="row" alignItems="center" sx={{ marginTop: '14px', flexWrap: 'wrap', columnGap: 1.25, rowGap: 1 }}>
					{monthDelta && (
						<>
							<Box sx={{
								color: monthDelta.diff >= 0 ? T.pos : T.neg,
								background: monthDelta.diff >= 0 ? T.posBg : T.negBg,
								padding: '0 12px',
								borderRadius: '999px',
								fontWeight: 600,
								fontSize: 13,
								minHeight: 28,
								display: 'inline-flex',
								alignItems: 'center',
								...sMono
							}}>
								{monthDelta.diff >= 0 ? '+' : ''}{monthDelta.pct.toFixed(2)}%
							</Box>
							<Typography sx={{ ...sMono, color: heroDim, fontSize: 13, lineHeight: '28px' }}>
								{monthDelta.diff >= 0 ? '+' : '−'}
								{fmtCurrency(Math.abs(monthDelta.diff), currency)} past month
							</Typography>
						</>
					)}
					{score > 0 && (
						<Box sx={{
							display: 'inline-flex',
							alignItems: 'center',
							gap: 0.75,
							background: 'rgba(255,255,255,0.1)',
							border: '1px solid rgba(255,255,255,0.18)',
							padding: '0 12px 0 4px',
							borderRadius: '999px',
							fontSize: 12,
							minHeight: 28
						}}>
							<Box sx={{
								width: 20,
								height: 20,
								borderRadius: '10px',
								background: healthGrade(score).color,
								color: '#0a0a0e',
								fontWeight: 800,
								display: 'inline-flex',
								alignItems: 'center',
								justifyContent: 'center',
								fontSize: 11,
								...sDisplay
							}}>
								{score}
							</Box>
							<FavoriteBorderOutlinedIcon sx={{ fontSize: 13, color: heroInk, opacity: 0.85 }} />
							<Typography sx={{ color: heroInk, fontSize: 12, fontWeight: 600 }}>
								Financial health
							</Typography>
							<Typography sx={{ color: heroDim, fontSize: 11 }}>· {grade(score)}</Typography>
						</Box>
					)}
				</Stack>
			</Box>

			<Box sx={{
				display: 'grid',
				gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)' },
				gap: { xs: 2, md: 3 },
				marginTop: { xs: '24px', md: '32px' },
				position: 'relative'
			}}>
				<Stat
					label="Liquid · 유동자산"
					value={loaded ? fmtCurrency(breakdown.liquid, currency) : null}
					T={T}
				/>
				<Stat
					label="Investments · 투자"
					value={loaded ? fmtCurrency(breakdown.invest, currency) : null}
					T={T}
					divider
				/>
				<Stat
					label="Real estate · 부동산"
					value={loaded ? fmtCurrency(breakdown.realEstate, currency) : null}
					T={T}
					divider
				/>
				<Stat
					label="Liabilities · 부채"
					value={loaded ? fmtCurrency(breakdown.liabilities, currency) : null}
					deltaColor={colorFor(T, breakdown.liabilities)}
					T={T}
					divider
				/>
			</Box>
		</Box>
	);
}
