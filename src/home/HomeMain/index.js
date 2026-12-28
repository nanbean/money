import React, { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import moment from 'moment-timezone';

import Box from '@mui/material/Box';

import Layout from '../../components/Layout';
import useT from '../../hooks/useT';
import useMobile from '../../hooks/useMobile';
import usePullToRefresh from '../../hooks/usePullToRefresh';

import { PullIndicator } from '../HomeTopBar';
import HomeHero from '../HomeHero';
import HomeCashFlow from '../HomeCashFlow';
import HomeWeeklySpend from '../HomeWeeklySpend';
import HomeUpcoming from '../HomeUpcoming';
import HomeAccountsGrid from '../HomeAccountsGrid';
import HomeRecentActivity from '../HomeRecentActivity';
import StockList from '../StockList';
import WeeklyRecap, { getISOWeekKey, DISMISS_KEY } from '../WeeklyRecap';

import { getWeeklyTransactionsAction } from '../../actions/couchdbActions';
import { updateInvestmentPriceAction } from '../../actions/priceActions';

// 미국 금요일 시간외 거래 마감(17:00 PT) ~ 한국 월요일 장 시작(KST 09:00)
const computeShowWeeklyRecap = () => {
	const now = moment();
	const fridayClose = moment.tz('America/Los_Angeles').isoWeekday(5).hour(17).minute(0).second(0).millisecond(0);
	if (fridayClose.isAfter(now)) fridayClose.subtract(7, 'days');
	const mondayOpen = moment.tz('Asia/Seoul').isoWeekday(1).hour(9).minute(0).second(0).millisecond(0);
	if (mondayOpen.isSameOrBefore(fridayClose)) mondayOpen.add(7, 'days');
	return now.isSameOrAfter(fridayClose) && now.isBefore(mondayOpen);
};
const showWeeklyRecapDay = computeShowWeeklyRecap();

export function HomeMain () {
	const dispatch = useDispatch();
	const T = useT();
	const isMobile = useMobile();
	const username = useSelector((state) => state.username);

	// 모바일은 Refresh 버튼 대신 맨 위에서 당겨 시세를 새로고침한다
	const onPullRefresh = useCallback(async () => {
		await Promise.all([
			username ? dispatch(updateInvestmentPriceAction()) : null,
			dispatch(getWeeklyTransactionsAction())
		]);
	}, [dispatch, username]);
	const { pull, refreshing } = usePullToRefresh(onPullRefresh, isMobile);

	const [weeklyRecapDismissed, setWeeklyRecapDismissed] = useState(
		() => localStorage.getItem(DISMISS_KEY) === getISOWeekKey()
	);

	useEffect(() => {
		dispatch(getWeeklyTransactionsAction());
	}, [dispatch]);

	const handleDismissWeeklyRecap = () => {
		localStorage.setItem(DISMISS_KEY, getISOWeekKey());
		setWeeklyRecapDismissed(true);
	};

	const showWeeklyRecap = showWeeklyRecapDay && !weeklyRecapDismissed;

	return (
		<Layout showPaper={false} title="Home">
			<Box sx={{
				background: T.bg,
				color: T.ink,
				maxWidth: 1320,
				padding: { xs: '16px 16px 32px', md: '24px 32px 60px' },
				minHeight: '100vh'
			}}>
				{isMobile && <PullIndicator pull={pull} refreshing={refreshing} T={T} />}
				<HomeHero />

				{showWeeklyRecap && (
					<Box sx={{ marginBottom: '20px' }}>
						<WeeklyRecap onDismiss={handleDismissWeeklyRecap} />
					</Box>
				)}

				{/* 3-column metrics row */}
				<Box sx={{
					display: 'grid',
					gridTemplateColumns: { xs: '1fr', md: '1.4fr 1fr 1fr' },
					gap: 2,
					marginBottom: '20px'
				}}>
					<HomeCashFlow />
					<HomeWeeklySpend />
					<HomeUpcoming />
				</Box>

				<HomeAccountsGrid />

				{/* 2-column row: Recent activity + side panels */}
				<Box sx={{
					display: 'grid',
					gridTemplateColumns: { xs: '1fr', md: '1.2fr 1fr' },
					gap: 2
				}}>
					<HomeRecentActivity />
					<StockList />
				</Box>
			</Box>
		</Layout>
	);
}

export default HomeMain;
