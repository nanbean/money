import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { keyframes } from '@mui/system';

import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';

import { PULL_THRESHOLD } from '../../hooks/usePullToRefresh';
import { sDisplay, sMono } from '../../utils/designTokens';

const spin = keyframes`from { transform: rotate(0deg); } to { transform: rotate(360deg); }`;

const BAR_HEIGHT = 44;

// 모바일 홈 상단 유리 헤더. 지켜보는 요소(히어로의 순자산 숫자)가 스크롤로 가려지면
// 나타나 "라벨 값"을 보여준다(iOS 주식 앱이 스크롤하면 종목 가격을 위에 띄우는 식).
export function HomeCompactHeader ({ watchRef, label, ko, value, T }) {
	const [compact, setCompact] = useState(false);

	useEffect(() => {
		const el = watchRef.current;
		if (!el || typeof IntersectionObserver === 'undefined') return undefined;
		const io = new IntersectionObserver(([entry]) => setCompact(!entry.isIntersecting), {
			rootMargin: `-${BAR_HEIGHT}px 0px 0px 0px`
		});
		io.observe(el);
		return () => io.disconnect();
	}, [watchRef]);

	return (
		<Box
			aria-hidden={!compact}
			sx={{
				position: 'fixed',
				top: 0,
				left: 0,
				right: 0,
				zIndex: 1050,
				paddingTop: 'env(safe-area-inset-top)',
				height: `calc(${BAR_HEIGHT}px + env(safe-area-inset-top))`,
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'center',
				gap: 1,
				background: T.dark ? 'rgba(10,10,15,0.62)' : 'rgba(250,250,247,0.72)',
				backdropFilter: 'blur(20px) saturate(180%)',
				WebkitBackdropFilter: 'blur(20px) saturate(180%)',
				borderBottom: `0.5px solid ${T.dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.10)'}`,
				opacity: compact ? 1 : 0,
				transform: compact ? 'none' : 'translateY(-6px)',
				transition: 'opacity 0.2s, transform 0.2s',
				pointerEvents: compact ? 'auto' : 'none'
			}}
		>
			<Typography sx={{ fontSize: 13, fontWeight: 600, color: T.ink2 }}>
				{label}
				{ko && <Box component="span" sx={{ fontWeight: 500 }}> · {ko}</Box>}
			</Typography>
			<Typography sx={{ ...sDisplay, ...sMono, fontFamily: sDisplay.fontFamily, fontSize: 17, fontWeight: 700, color: T.ink }}>
				{value}
			</Typography>
		</Box>
	);
}

HomeCompactHeader.propTypes = {
	label: PropTypes.string.isRequired,
	T: PropTypes.object.isRequired,
	value: PropTypes.node.isRequired,
	watchRef: PropTypes.object.isRequired,
	ko: PropTypes.string
};

// 맨 위에서 당길 때 내려오는 새로고침 표시
export function PullIndicator ({ pull, refreshing, T }) {
	const progress = Math.min(1, pull / PULL_THRESHOLD);
	const show = pull > 0 || refreshing;
	return (
		<Box sx={{
			position: 'fixed',
			top: 'calc(8px + env(safe-area-inset-top))',
			left: '50%',
			zIndex: 1060,
			width: 36,
			height: 36,
			marginLeft: '-18px',
			borderRadius: '18px',
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'center',
			background: T.dark ? 'rgba(40,40,48,0.75)' : 'rgba(255,255,255,0.85)',
			backdropFilter: 'blur(16px)',
			WebkitBackdropFilter: 'blur(16px)',
			boxShadow: T.dark ? '0 4px 14px rgba(0,0,0,0.4)' : '0 4px 14px rgba(15,23,42,0.14)',
			color: progress >= 1 || refreshing ? T.acc.bright : T.ink2,
			opacity: show ? Math.max(progress, refreshing ? 1 : 0) : 0,
			transform: `translateY(${refreshing ? 8 : pull * 0.6 - 10}px) scale(${0.6 + 0.4 * (refreshing ? 1 : progress)})`,
			transition: pull > 0 && !refreshing ? 'none' : 'transform 0.25s, opacity 0.25s',
			pointerEvents: 'none'
		}}>
			<RefreshRoundedIcon sx={{
				fontSize: 20,
				transform: refreshing ? undefined : `rotate(${progress * 270}deg)`,
				animation: refreshing ? `${spin} 0.8s linear infinite` : 'none'
			}} />
		</Box>
	);
}

PullIndicator.propTypes = {
	pull: PropTypes.number.isRequired,
	refreshing: PropTypes.bool.isRequired,
	T: PropTypes.object.isRequired
};
