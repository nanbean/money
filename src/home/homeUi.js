import React from 'react';
import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import { sDisplay } from '../utils/designTokens';

// 홈 카드 공통 모양. 다크는 옅은 테두리, 라이트는 테두리 대신 옅은 그림자로 띄운다.
export const cardSx = (T) => ({
	background: T.surf,
	color: T.ink,
	borderRadius: '20px',
	border: T.dark ? `1px solid ${T.rule}` : '1px solid rgba(15,23,42,0.04)',
	boxShadow: T.dark ? 'none' : '0 1px 2px rgba(15,23,42,0.04), 0 6px 20px rgba(15,23,42,0.05)'
});

// 눌러서 들어가는 줄. 터치 기기에서는 hover 가 눌린 채 남으므로 hover 는 마우스에서만 쓰고,
// 누르는 동안만 배경을 깐다.
export const pressableRowSx = (T) => ({
	cursor: 'pointer',
	borderRadius: '10px',
	transition: 'background 0.12s, transform 0.12s',
	WebkitTapHighlightColor: 'transparent',
	'@media (hover: hover)': { '&:hover': { background: T.surf2 } },
	'&:active': { background: T.surf2, transform: 'scale(0.985)' }
});

// 카드 제목 한 가지: 영어 제목 + 한글 병기, 오른쪽에는 보조 정보나 "전체 ›" 링크.
export function SectionHeader ({ title, ko, right, to, toLabel = '전체', size = 'card', T, sx }) {
	const big = size === 'section';
	return (
		<Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1} sx={{ minHeight: 28, ...sx }}>
			<Typography sx={{ ...sDisplay, fontSize: big ? 20 : 17, fontWeight: 700, color: T.ink, margin: 0, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
				{title}
				{ko && <Box component="span" sx={{ color: T.ink2, fontWeight: 500, fontSize: big ? 14 : 13 }}> · {ko}</Box>}
			</Typography>
			{to ? (
				<Link to={to} style={{ textDecoration: 'none', flexShrink: 0 }}>
					<Typography sx={{ fontSize: 13, color: T.acc.bright, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
						{toLabel} <Box component="span" sx={{ fontSize: 16, lineHeight: 1, marginTop: '-1px' }}>›</Box>
					</Typography>
				</Link>
			) : right ? (
				<Box sx={{ flexShrink: 0, fontSize: 12, color: T.ink2, display: 'flex', alignItems: 'center' }}>{right}</Box>
			) : null}
		</Stack>
	);
}

SectionHeader.propTypes = {
	T: PropTypes.object.isRequired,
	title: PropTypes.node.isRequired,
	ko: PropTypes.node,
	right: PropTypes.node,
	size: PropTypes.oneOf(['card', 'section']),
	sx: PropTypes.object,
	to: PropTypes.string,
	toLabel: PropTypes.string
};
