import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link } from 'react-router-dom';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import LogoutOutlinedIcon from '@mui/icons-material/LogoutOutlined';
import LoginOutlinedIcon from '@mui/icons-material/LoginOutlined';

import DesignPage from '../components/DesignPage';
import { MORE_GROUPS } from '../components/BottomNav/moreItems';

import { logoutAction } from '../actions/authActions';
import useT from '../hooks/useT';
import { sDisplay } from '../utils/designTokens';

// 모바일 "더보기" 탭. iOS 의 더보기 탭·토스 "전체" 탭처럼 하단 탭에 없는 메뉴를
// 묶음별 카드 목록으로 보여준다.
const initialsOf = (username) => (username || 'OE')
	.toString()
	.split(/\s+/)
	.map(s => s[0])
	.filter(Boolean)
	.slice(0, 2)
	.join('')
	.toUpperCase();

function Row ({ to, onClick, Icon, label, sub, danger, last, T }) {
	const body = (
		<Box sx={{
			display: 'flex',
			alignItems: 'center',
			gap: 1.5,
			minHeight: 52,
			paddingX: 2,
			cursor: 'pointer',
			color: danger ? T.neg : T.ink,
			WebkitTapHighlightColor: 'transparent',
			'&:active': { background: T.surf2 }
		}}>
			<Box sx={{
				width: 30,
				height: 30,
				borderRadius: '8px',
				display: 'inline-flex',
				alignItems: 'center',
				justifyContent: 'center',
				background: danger ? 'transparent' : T.acc.bg,
				color: danger ? T.neg : T.acc.deep,
				flexShrink: 0
			}}>
				<Icon sx={{ fontSize: 18 }} />
			</Box>
			<Box sx={{
				flex: 1,
				minWidth: 0,
				display: 'flex',
				alignItems: 'center',
				alignSelf: 'stretch',
				gap: 1,
				borderBottom: last ? 'none' : `1px solid ${T.rule}`
			}}>
				<Typography sx={{ fontSize: 15, fontWeight: 500, flex: 1 }}>{label}</Typography>
				{sub && <Typography sx={{ fontSize: 12, color: T.ink2 }}>{sub}</Typography>}
				{!danger && <ChevronRightIcon sx={{ fontSize: 20, color: T.ink2 }} />}
			</Box>
		</Box>
	);
	if (to) return <Link to={to} style={{ textDecoration: 'none', color: 'inherit' }}>{body}</Link>;
	return <Box component="button" type="button" onClick={onClick} sx={{ all: 'unset', display: 'block', width: '100%' }}>{body}</Box>;
}

function Card ({ children, T }) {
	return (
		<Box sx={{ background: T.surf, border: `1px solid ${T.rule}`, borderRadius: '16px', overflow: 'hidden' }}>
			{children}
		</Box>
	);
}

function More () {
	const username = useSelector((state) => state.username);
	const settings = useSelector((state) => state.settings || {});
	const dispatch = useDispatch();
	const T = useT();

	const fxLabel = settings.exchangeRate
		? `USD/KRW ${Number(settings.exchangeRate).toLocaleString('en-US', { maximumFractionDigits: 0 })}`
		: '';

	return (
		<DesignPage title="More" titleKo="더보기">
			<Stack spacing={2.5}>
				{/* 프로필 */}
				<Card T={T}>
					<Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, padding: 2 }}>
						<Box sx={{
							width: 44,
							height: 44,
							borderRadius: '22px',
							background: T.acc.hero,
							color: '#fff',
							display: 'inline-flex',
							alignItems: 'center',
							justifyContent: 'center',
							...sDisplay,
							fontSize: 15,
							fontWeight: 700,
							flexShrink: 0
						}}>
							{initialsOf(username)}
						</Box>
						<Box sx={{ minWidth: 0 }}>
							<Typography sx={{ fontSize: 16, fontWeight: 700, color: T.ink, overflow: 'hidden', textOverflow: 'ellipsis' }}>
								{username || '로그인하지 않음'}
							</Typography>
							{fxLabel && <Typography sx={{ fontSize: 12, color: T.ink2 }}>{fxLabel}</Typography>}
						</Box>
					</Box>
				</Card>

				{MORE_GROUPS.map(group => (
					<Box key={group.title}>
						<Typography sx={{ fontSize: 12, fontWeight: 600, color: T.ink2, paddingX: 1, marginBottom: 0.75 }}>
							{group.title}
						</Typography>
						<Card T={T}>
							{group.items.map((item, i) => (
								<Row key={item.path} to={item.path} Icon={item.Icon} label={item.ko} sub={item.en} last={i === group.items.length - 1} T={T} />
							))}
						</Card>
					</Box>
				))}

				<Card T={T}>
					{username
						? <Row onClick={() => dispatch(logoutAction())} Icon={LogoutOutlinedIcon} label="로그아웃" danger last T={T} />
						: <Row to="/signin" Icon={LoginOutlinedIcon} label="로그인" last T={T} />}
				</Card>
			</Stack>
		</DesignPage>
	);
}

export default More;
