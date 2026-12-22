import React from 'react';
import PropTypes from 'prop-types';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';

import { sMono, fmtCurrency } from '../../utils/designTokens';

// 평생계획 연도별 상세의 수입·지출·자산 열. 그룹(차트와 같은 색) → 펼치면 항목.

const PREVIEW = 3;

function Section ({ title, section, note, sectionKey, expanded, onToggle, scale, currency, colors, T }) {
	const absTotal = section.groups.reduce((s, g) => s + Math.abs(g.total), 0) || 1;
	const money = (v) => fmtCurrency(scale(v), currency);
	return (
		<Box sx={{ minWidth: 0 }}>
			<Stack direction="row" justifyContent="space-between" alignItems="baseline" spacing={1} sx={{ paddingBottom: 0.5, marginBottom: 0.75, borderBottom: `1px solid ${T.rule}` }}>
				<Typography sx={{ fontSize: 11, color: T.ink2, fontWeight: 600, letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>{title} 합</Typography>
				<Stack direction="row" spacing={0.75} alignItems="baseline" sx={{ minWidth: 0 }}>
					{note && <Typography sx={{ fontSize: 10, color: T.ink2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{note}</Typography>}
					<Typography sx={{ ...sMono, fontSize: 12, fontWeight: 700, color: section.total < 0 ? T.neg : T.ink, whiteSpace: 'nowrap' }}>
						{section.groups.length ? money(section.total) : '—'}
					</Typography>
				</Stack>
			</Stack>
			{section.groups.map((g) => {
				const id = `${sectionKey}:${g.key}`;
				const open = expanded.has(id);
				const color = g.hue ? colors[g.hue] : T.ink2;
				const muted = !g.hue;
				return (
					<Box key={g.key} sx={{ marginBottom: 0.75 }}>
						<Stack direction="row" alignItems="center" spacing={0.75} onClick={() => onToggle(id)}
							sx={{ cursor: 'pointer', borderRadius: '6px', paddingBlock: '2px', '&:hover': { background: T.surf2 } }}>
							<ChevronRightIcon sx={{ fontSize: 14, color: T.ink2, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s', flexShrink: 0 }} />
							<Box sx={{ width: 8, height: 8, borderRadius: '2px', flexShrink: 0, background: muted ? 'transparent' : color, border: `1.5px solid ${color}`, boxSizing: 'border-box' }} />
							<Typography sx={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 600, color: muted ? T.ink2 : T.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
								{g.label}
								{muted && <Box component="span" sx={{ fontWeight: 400, fontSize: 11 }}> · 순자산 영향 없음</Box>}
							</Typography>
							<Typography sx={{ ...sMono, fontSize: 12, fontWeight: 600, color: g.total < 0 ? T.neg : muted ? T.ink2 : T.ink, whiteSpace: 'nowrap' }}>{money(g.total)}</Typography>
						</Stack>
						<Box sx={{ marginLeft: '36px', height: 3, borderRadius: '2px', background: T.dark ? T.rule : T.surf2, overflow: 'hidden', marginTop: '2px' }}>
							<Box sx={{ height: '100%', width: `${(Math.abs(g.total) / absTotal) * 100}%`, background: color, opacity: muted ? 0.4 : 0.8 }} />
						</Box>
						{!open && (
							<Typography sx={{ marginLeft: '36px', marginTop: '2px', fontSize: 11, color: T.ink2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
								{g.items.slice(0, PREVIEW).map(([l]) => l).join(' · ')}{g.items.length > PREVIEW ? ` 외 ${g.items.length - PREVIEW}` : ''}
							</Typography>
						)}
						{open && g.items.map(([label, v]) => (
							<Stack key={label} direction="row" justifyContent="space-between" spacing={1} sx={{ marginLeft: '36px', paddingBlock: '1px' }}>
								<Typography sx={{ fontSize: 12, color: T.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</Typography>
								<Typography sx={{ ...sMono, fontSize: 12, color: v < 0 ? T.neg : T.ink2, whiteSpace: 'nowrap' }}>{money(v)}</Typography>
							</Stack>
						))}
					</Box>
				);
			})}
		</Box>
	);
}

Section.propTypes = {
	colors: PropTypes.object.isRequired,
	currency: PropTypes.string.isRequired,
	expanded: PropTypes.instanceOf(Set).isRequired,
	onToggle: PropTypes.func.isRequired,
	scale: PropTypes.func.isRequired,
	section: PropTypes.object.isRequired,
	sectionKey: PropTypes.string.isRequired,
	T: PropTypes.object.isRequired,
	title: PropTypes.string.isRequired,
	note: PropTypes.string
};

export default function PlannerYearDetail ({ detail, expanded, onToggle, scale, currency, colors, T }) {
	const common = { expanded, onToggle, scale, currency, colors, T };
	return (
		<Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: { xs: 2, md: 3 } }}>
			<Section title="수입" sectionKey="income" section={detail.income} {...common} />
			<Section title="지출" sectionKey="expense" section={detail.expense} {...common}
				note={detail.principal ? `원금 상환 ${fmtCurrency(scale(detail.principal), currency)} 포함` : undefined} />
			<Section title="자산" sectionKey="assets" section={detail.assets} {...common} />
		</Box>
	);
}

PlannerYearDetail.propTypes = {
	colors: PropTypes.object.isRequired,
	currency: PropTypes.string.isRequired,
	detail: PropTypes.object.isRequired,
	expanded: PropTypes.instanceOf(Set).isRequired,
	onToggle: PropTypes.func.isRequired,
	scale: PropTypes.func.isRequired,
	T: PropTypes.object.isRequired
};
