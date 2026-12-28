import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

import HomeOutlinedIcon from '@mui/icons-material/HomeOutlined';
import TrendingUpOutlinedIcon from '@mui/icons-material/TrendingUpOutlined';
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined';
import PieChartOutlineIcon from '@mui/icons-material/PieChartOutline';
import MenuIcon from '@mui/icons-material/Menu';

import { MORE_PATH, isMorePath } from './moreItems';
import useMobile from '../../hooks/useMobile';
import useT from '../../hooks/useT';
import { glassSx, lensSx } from '../../utils/glass';

// Mobile-only bottom navigation. Renders nothing on desktop where the
// sidebar is always visible. Five slots: four primary destinations + a
// "More" tab (/more) that lists the remaining links (Accounts, Net worth,
// Lifetime, Thesis, Search, Settings) like the iOS More tab.
//
// 화면 가장자리에서 떠 있는 캡슐형이다(토스 하단 탭과 같은 형태). 반투명 배경에
// 블러를 걸어 뒤 콘텐츠가 비치고, 선택된 탭에만 알약 배경을 깐다.
const NAV_HEIGHT = 64;
const NAV_GAP = 10; // 캡슐 아래·좌우 띄움
// 캡슐이 차지하는 아래 높이(+12px 숨 쉴 틈). 본문의 아래 여백과, 캡슐 위에 띄울
// 요소(토스트 등)의 bottom 으로 쓴다.
// 아래 띄움은 홈 인디케이터 영역(safe area)과 NAV_GAP 중 큰 쪽. 홈 버튼 기기에서는 NAV_GAP 만 띄운다.
const NAV_BOTTOM = `max(${NAV_GAP}px, env(safe-area-inset-bottom))`;
export const BOTTOM_NAV_SPACE = `calc(${NAV_HEIGHT + 12}px + ${NAV_BOTTOM})`;

const NAV_ITEMS = [
	{ path: '/', exact: true, en: 'Home', ko: '홈', Icon: HomeOutlinedIcon },
	{ path: '/investments', en: 'Invest', ko: '투자', Icon: TrendingUpOutlinedIcon },
	{ path: '/spending', en: 'Spend', ko: '지출', Icon: ReceiptLongOutlinedIcon },
	{ path: '/report', en: 'Reports', ko: '리포트', Icon: PieChartOutlineIcon }
];

const isActive = (item, pathname) => {
	if (item.exact) return pathname === item.path;
	return pathname === item.path || pathname.startsWith(`${item.path}/`);
};

// 이미 보고 있는 탭을 다시 누르면 주소가 그대로라 ScrollToTop 이 돌지 않는다.
// 그때는 맨 위로 부드럽게 올린다.
export const scrollToTopSmooth = () => window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });

const SLOT_COUNT = NAV_ITEMS.length + 1; // + 더보기
const PAD = 6;

function BottomNav () {
	const isMobile = useMobile();
	const navigate = useNavigate();
	const location = useLocation();
	const T = useT();
	const barRef = useRef(null);
	const drag = useRef({ startX: null, moved: false, suppressUntil: 0 });
	// 누르고 있는 동안의 상태. index 는 표시할 칸, x 는 끄는 중인 알약의 왼쪽 위치(px).
	// null 이면 현재 탭을 표시한다.
	const [press, setPress] = useState(null);
	// 손을 뗀 뒤 화면이 실제로 바뀔 때까지 알약이 고른 칸에 머물게 한다.
	// 그러지 않으면 뗀 순간(아직 이전 주소) 이전 탭 쪽으로 돌아가다가 다시 출발해 멈칫한다.
	const [pending, setPending] = useState(null);
	useEffect(() => { setPending(null); }, [location.pathname]);
	// 같은 탭을 다시 눌러(맨 위로 스크롤) 주소가 그대로인 경우를 위해 잠시 뒤 푼다
	useEffect(() => {
		if (pending === null) return undefined;
		const timer = setTimeout(() => setPending(null), 800);
		return () => clearTimeout(timer);
	}, [pending]);

	if (!isMobile) return null;

	const tabIndex = NAV_ITEMS.findIndex(item => isActive(item, location.pathname));
	const activeIndex = tabIndex >= 0 ? tabIndex : isMorePath(location.pathname) ? NAV_ITEMS.length : -1;
	const pressIndex = press ? press.index : null;
	const shownIndex = pressIndex ?? pending ?? (activeIndex >= 0 ? activeIndex : null);
	const dragging = press?.x != null;

	// 손가락 위치를 알약 왼쪽 위치(손가락이 알약 가운데)와 가장 가까운 칸으로 바꾼다
	const measure = (clientX) => {
		const rect = barRef.current.getBoundingClientRect();
		const slot = (rect.width - PAD * 2) / SLOT_COUNT;
		const x = Math.min(slot * (SLOT_COUNT - 1), Math.max(0, clientX - rect.left - PAD - slot / 2));
		return { x, index: Math.round(x / slot) };
	};

	const select = (index) => {
		// 탭의 첫 화면에 있으면 맨 위로, 하위 화면이면 첫 화면으로 돌아간다
		const path = index === NAV_ITEMS.length ? MORE_PATH : NAV_ITEMS[index].path;
		if (location.pathname === path) scrollToTopSmooth();
		else navigate(path);
	};

	// iOS 탭 바처럼 누른 채 좌우로 끌면 알약이 손가락을 계속 따라오고, 뗀 칸으로 이동한다.
	// 끌지 않고 뗀 탭은 원래 click(Link) 으로 처리한다.
	const DRAG_THRESHOLD = 6;
	const onPointerDown = (e) => {
		drag.current = { startX: e.clientX, moved: false, suppressUntil: 0 };
		setPress({ index: measure(e.clientX).index, x: null });
	};
	const onPointerMove = (e) => {
		if (drag.current.startX === null) return;
		if (!drag.current.moved && Math.abs(e.clientX - drag.current.startX) < DRAG_THRESHOLD) return;
		drag.current.moved = true;
		setPress(measure(e.clientX));
	};
	const onPointerUp = (e) => {
		if (drag.current.startX === null) return;
		const { moved } = drag.current;
		// 끌다가 뗀 뒤 처음 누른 칸의 click 이 따라올 수 있다(브라우저마다 다르다). 잠깐 막는다.
		drag.current = { startX: null, moved: false, suppressUntil: moved ? Date.now() + 400 : 0 };
		const index = moved ? measure(e.clientX).index : press?.index;
		setPress(null);
		if (index != null) setPending(index);
		if (moved) select(index);
	};
	const onPointerCancel = () => {
		drag.current = { startX: null, moved: false, suppressUntil: 0 };
		setPress(null);
	};
	const onClickCapture = (e) => {
		if (Date.now() > drag.current.suppressUntil) return;
		drag.current.suppressUntil = 0;
		e.preventDefault();
		e.stopPropagation();
	};

	const itemSx = (lit) => ({
		position: 'relative',
		zIndex: 1,
		display: 'flex',
		flexDirection: 'column',
		alignItems: 'center',
		justifyContent: 'center',
		gap: '3px',
		flex: 1,
		minWidth: 0,
		textDecoration: 'none',
		background: 'transparent',
		border: 'none',
		fontFamily: 'inherit',
		cursor: 'pointer',
		padding: 0,
		color: lit ? T.ink : T.ink2,
		transition: 'color 0.15s',
		WebkitTapHighlightColor: 'transparent',
		WebkitTouchCallout: 'none',
		userSelect: 'none'
	});

	// 누르고 있는 동안 렌즈 아래 아이콘을 살짝 키운다
	const iconSx = (lit) => ({
		fontSize: 23,
		transform: lit && press ? 'scale(1.14)' : 'none',
		transition: 'transform 0.2s cubic-bezier(0.3, 1.4, 0.5, 1)'
	});

	const labelSx = (lit) => ({ fontSize: 11, fontWeight: lit ? 700 : 500, lineHeight: 1 });

	return (
		<Box
			ref={barRef}
			data-no-ptr
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={onPointerCancel}
			onClickCapture={onClickCapture}
			onContextMenu={e => e.preventDefault()}
			sx={{
				position: 'fixed',
				left: NAV_GAP,
				right: NAV_GAP,
				bottom: NAV_BOTTOM,
				zIndex: 1100,
				marginX: 'auto',
				maxWidth: 480,
				height: NAV_HEIGHT,
				padding: `${PAD}px`,
				display: 'flex',
				touchAction: 'none',
				...glassSx(T, { radius: NAV_HEIGHT / 2 })
			}}
		>
			{/* 선택 표시는 알약 하나가 칸 사이를 미끄러져 움직인다 */}
			<Box sx={{
				position: 'absolute',
				top: PAD,
				bottom: PAD,
				left: PAD,
				width: `calc((100% - ${PAD * 2}px) / ${SLOT_COUNT})`,
				borderRadius: `${(NAV_HEIGHT - PAD * 2) / 2}px`,
				...lensSx(T, Boolean(press)),
				// 끄는 동안에는 손가락 위치 그대로(전환 없이), 떼면 칸으로 튕기듯 들어간다
				transform: `translateX(${dragging ? `${press.x}px` : `${(shownIndex ?? 0) * 100}%`}) scale(${press ? 1.08 : 1})`,
				opacity: shownIndex === null ? 0 : 1,
				transition: dragging
					? 'opacity 0.15s, background 0.2s, box-shadow 0.2s'
					: 'transform 0.28s cubic-bezier(0.3, 1.3, 0.5, 1), opacity 0.15s, background 0.2s, box-shadow 0.2s',
				pointerEvents: 'none'
			}} />
			{NAV_ITEMS.map((item, i) => {
				const active = i === activeIndex;
				const lit = i === shownIndex;
				const { Icon } = item;
				return (
					<Box key={item.path} component={Link} to={item.path} draggable={false} onClick={active ? scrollToTopSmooth : undefined} sx={itemSx(lit)}>
						<Icon sx={iconSx(lit)}/>
						<Typography sx={labelSx(lit)}>{item.ko}</Typography>
					</Box>
				);
			})}
			<Box component={Link} to={MORE_PATH} draggable={false} onClick={location.pathname === MORE_PATH ? scrollToTopSmooth : undefined} sx={itemSx(shownIndex === NAV_ITEMS.length)}>
				<MenuIcon sx={iconSx(shownIndex === NAV_ITEMS.length)}/>
				<Typography sx={labelSx(shownIndex === NAV_ITEMS.length)}>더보기</Typography>
			</Box>
		</Box>
	);
}

export default BottomNav;
