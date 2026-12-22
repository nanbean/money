import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import { sMono } from '../../utils/designTokens';
import { assignRows } from '../../utils/lifeTimeline';

// 평생계획 Milestones. 데스크톱은 사람별 줄 타임라인, 좁은 화면은 생애 단계별 목록.

const ROW_H = 36;
const PAD_X = 6;
const LABEL_COL = 64;

// 라벨 폭 추정 (한글은 글자 크기만큼, 나머지는 0.6배)
const textWidth = (s, size) => [...String(s)].reduce((w, ch) => w + (/[ㄱ-힝]/.test(ch) ? size : size * 0.6), 0);

const yearsAway = (year, currentYear) => {
	const n = year - currentYear;
	if (n === 0) return '올해';
	return n > 0 ? `${n}년 후` : `${-n}년 전`;
};

const metaOf = (item) => `${item.year}${item.endYear ? `–${item.endYear}` : ''}${item.age != null ? ` · ${item.age}세` : ''}`;

const NextBanner = ({ next, currentYear, color, T }) => {
	if (!next) return null;
	return (
		<Stack direction="row" spacing={1} alignItems="baseline" sx={{ marginBottom: 1.5, flexWrap: 'wrap', rowGap: 0.25 }}>
			<Typography sx={{ fontSize: 11, color: T.ink2, fontWeight: 600, letterSpacing: '0.06em' }}>NEXT · 다음</Typography>
			<Typography sx={{ ...sMono, fontSize: 13, color: T.ink2 }}>{next.endYear ? `${next.year}–${next.endYear}` : next.year}</Typography>
			<Typography sx={{ fontSize: 15, fontWeight: 700, color }}>{next.title}{next.endYear ? ' 시작' : ''}</Typography>
			<Typography sx={{ fontSize: 12, color: T.ink2 }}>{yearsAway(next.year, currentYear)}</Typography>
		</Stack>
	);
};

NextBanner.propTypes = {
	color: PropTypes.string,
	currentYear: PropTypes.number,
	next: PropTypes.object,
	T: PropTypes.object
};

function LaneChart ({ lanes, firstYear, lastYear, currentYear, activeYear, phases, phaseMeta, kindColor, onSelect, T }) {
	const trackRef = useRef(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const el = trackRef.current;
		if (!el) return undefined;
		setWidth(el.clientWidth);
		if (typeof ResizeObserver === 'undefined') return undefined;
		const ro = new ResizeObserver(() => setWidth(el.clientWidth));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const span = Math.max(1, lastYear - firstYear);
	const x = (year) => PAD_X + ((Math.min(Math.max(year, firstYear), lastYear) - firstYear) / span) * Math.max(0, width - PAD_X * 2);
	const bandFill = T.dark ? '#ffffff' : '#000000';

	// 줄마다 라벨이 겹치지 않게 행을 나눈다
	const laid = lanes.map((lane) => {
		const boxes = lane.items.map((item) => {
			const w = Math.max(textWidth(item.label, 12) * 1.05, textWidth(metaOf(item), 11)) + 4;
			const x1 = x(item.year);
			const x2 = item.endYear ? x(item.endYear) : x1;
			// 오른쪽 끝을 넘으면 점 왼쪽으로 붙인다
			const flip = !item.endYear && x1 - 4 + w > width;
			const start = flip ? x1 + 4 - w : x1 - 4;
			return { item, x1, x2, w, flip, start, end: Math.max(start + w, x2) };
		});
		const rows = assignRows(boxes, 10);
		const rowCount = Math.max(1, ...rows.map(r => r + 1));
		return { lane, boxes: boxes.map((b, i) => ({ ...b, row: rows[i] })), height: rowCount * ROW_H + 8 };
	});

	const ticks = [];
	for (let y = Math.ceil(firstYear / 10) * 10; y <= lastYear; y += 10) ticks.push(y);
	if (ticks[0] - firstYear > 3) ticks.unshift(firstYear);
	if (lastYear - ticks[ticks.length - 1] > 3) ticks.push(lastYear);

	const isActive = (item) => (item.endYear ? activeYear >= item.year && activeYear <= item.endYear : activeYear === item.year);

	return (
		<Stack direction="row">
			{/* 줄 이름 */}
			<Box sx={{ width: LABEL_COL, flexShrink: 0 }}>
				<Box sx={{ height: 20 }} />
				{laid.map(({ lane, height }) => (
					<Box key={lane.key} sx={{ height, display: 'flex', alignItems: 'flex-start', paddingTop: '4px', borderTop: `1px solid ${T.rule}` }}>
						<Typography sx={{ fontSize: 12, fontWeight: 600, color: lane.person ? T.ink : T.ink2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lane.label}</Typography>
					</Box>
				))}
				<Box sx={{ height: 20 }} />
			</Box>

			{/* 트랙 */}
			<Box ref={trackRef} sx={{ position: 'relative', flex: 1, minWidth: 0 }}>
				{width > 0 && (
					<>
						{/* 생애 단계 띠 + 이름 */}
						{phases.map(p => (
							<Box key={`band-${p.start}`} sx={{ position: 'absolute', top: 0, bottom: 20, left: x(p.start), width: Math.max(0, x(p.to) - x(p.start)), background: bandFill, opacity: phaseMeta[p.key]?.opacity || 0, pointerEvents: 'none' }} />
						))}
						{phases.map(p => (
							<Typography key={`ph-${p.start}`} sx={{ position: 'absolute', top: 2, left: x(p.start) + 4, fontSize: 10, color: T.ink2, whiteSpace: 'nowrap', pointerEvents: 'none' }}>
								{phaseMeta[p.key]?.label}
							</Typography>
						))}
						{/* 올해, 선택한 해 */}
						<Box sx={{ position: 'absolute', top: 16, bottom: 20, left: x(currentYear), width: '2px', marginLeft: '-1px', background: T.acc.deep, opacity: 0.6, pointerEvents: 'none' }} />
						{activeYear !== currentYear && (
							<Box sx={{ position: 'absolute', top: 16, bottom: 20, left: x(activeYear), width: '2px', marginLeft: '-1px', background: T.ink, opacity: 0.25, pointerEvents: 'none' }} />
						)}
					</>
				)}

				<Box sx={{ height: 20 }} />
				{laid.map(({ lane, boxes, height }) => (
					<Box key={lane.key} sx={{ position: 'relative', height, borderTop: `1px solid ${T.rule}` }}>
						{width > 0 && boxes.map(({ item, x1, x2, flip, start, row }) => {
							const color = kindColor(item.kind);
							const top = 6 + row * ROW_H;
							const active = isActive(item);
							return (
								<Box key={`${item.year}-${item.label}`} onClick={() => onSelect(item.year)} title={`${item.title} · ${metaOf(item)}`}
									sx={{ position: 'absolute', top, left: 0, right: 0, height: ROW_H - 4, pointerEvents: 'none' }}>
									{item.endYear ? (
										<Box sx={{ position: 'absolute', top: 3, left: x1, width: Math.max(4, x2 - x1), height: 6, borderRadius: '3px', background: color, opacity: 0.85 }} />
									) : (
										<Box sx={{
											position: 'absolute', top: 1, left: x1 - 5, width: 10, height: 10, borderRadius: '5px',
											background: item.kind === 'end' ? 'transparent' : color,
											border: `2px solid ${color}`, boxSizing: 'border-box'
										}} />
									)}
									<Box sx={{
										position: 'absolute', top: 12, left: start, textAlign: flip ? 'right' : 'left',
										cursor: 'pointer', pointerEvents: 'auto', borderRadius: '4px', paddingInline: '2px',
										background: active ? T.surf2 : 'transparent',
										'&:hover': { background: T.surf2 }
									}}>
										<Typography sx={{ fontSize: 12, lineHeight: 1.2, fontWeight: item.kind === 'warn' || item.kind === 'retire' ? 700 : 600, color: item.kind === 'warn' ? color : item.kind === 'end' ? T.ink2 : T.ink, whiteSpace: 'nowrap' }}>
											{item.label}
										</Typography>
										<Typography sx={{ ...sMono, fontSize: 11, lineHeight: 1.2, color: T.ink2, whiteSpace: 'nowrap' }}>{metaOf(item)}</Typography>
									</Box>
								</Box>
							);
						})}
					</Box>
				))}

				{/* 연도 눈금 */}
				<Box sx={{ position: 'relative', height: 20, borderTop: `1px solid ${T.rule}` }}>
					{width > 0 && ticks.map(y => (
						<Typography key={y} sx={{ ...sMono, position: 'absolute', top: 4, left: x(y), transform: 'translateX(-50%)', fontSize: 10, color: T.ink2 }}>{y}</Typography>
					))}
				</Box>
			</Box>
		</Stack>
	);
}

LaneChart.propTypes = {
	currentYear: PropTypes.number.isRequired,
	firstYear: PropTypes.number.isRequired,
	kindColor: PropTypes.func.isRequired,
	lanes: PropTypes.array.isRequired,
	lastYear: PropTypes.number.isRequired,
	onSelect: PropTypes.func.isRequired,
	T: PropTypes.object.isRequired,
	activeYear: PropTypes.number,
	phaseMeta: PropTypes.object,
	phases: PropTypes.array
};

function PhaseList ({ items, currentYear, activeYear, phases, phaseMeta, kindColor, onSelect, T }) {
	// 항목을 시작 연도가 속한 생애 단계에 넣는다 (첫 단계 앞은 첫 단계로)
	const groups = phases.map(p => ({ ...p, items: [] }));
	if (!groups.length) groups.push({ key: null, start: -Infinity, end: Infinity, items: [] });
	items.forEach((item) => {
		const g = groups.find(p => item.year >= p.start && item.year <= p.end) || (item.year < groups[0].start ? groups[0] : groups[groups.length - 1]);
		g.items.push(item);
	});

	return (
		<Stack spacing={1.5}>
			{groups.filter(g => g.items.length).map(g => (
				<Box key={`${g.key}-${g.start}`}>
					{g.key && (
						<Stack direction="row" spacing={1} alignItems="baseline" sx={{ paddingBottom: 0.5, marginBottom: 0.5, borderBottom: `1px solid ${T.rule}` }}>
							<Typography sx={{ fontSize: 12, fontWeight: 700, color: T.ink }}>{phaseMeta[g.key]?.label}</Typography>
							<Typography sx={{ ...sMono, fontSize: 11, color: T.ink2 }}>{g.start}–{g.end}</Typography>
						</Stack>
					)}
					{g.items.map(item => {
						const color = kindColor(item.kind);
						const active = item.endYear ? activeYear >= item.year && activeYear <= item.endYear : activeYear === item.year;
						return (
							<Stack key={`${item.lane}-${item.year}-${item.label}`} direction="row" spacing={1} alignItems="center" onClick={() => onSelect(item.year)}
								sx={{ cursor: 'pointer', paddingBlock: '4px', borderRadius: '6px', background: active ? T.surf2 : 'transparent', '&:hover': { background: T.surf2 } }}>
								<Typography sx={{ ...sMono, fontSize: 12, color: T.ink2, width: 74, flexShrink: 0 }}>{item.endYear ? `${item.year}–${String(item.endYear).slice(2)}` : item.year}</Typography>
								<Box sx={{ width: 8, height: 8, borderRadius: '4px', flexShrink: 0, background: item.kind === 'end' ? 'transparent' : color, border: `2px solid ${color}`, boxSizing: 'border-box' }} />
								<Typography sx={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: item.kind === 'warn' || item.kind === 'retire' ? 700 : 500, color: item.kind === 'warn' ? color : item.kind === 'end' ? T.ink2 : T.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
									{item.title}
									{item.age != null && <Box component="span" sx={{ color: T.ink2, fontWeight: 400 }}> · {item.age}세</Box>}
								</Typography>
								<Typography sx={{ fontSize: 11, color: T.ink2, flexShrink: 0 }}>{yearsAway(item.year, currentYear)}</Typography>
							</Stack>
						);
					})}
				</Box>
			))}
		</Stack>
	);
}

PhaseList.propTypes = {
	currentYear: PropTypes.number.isRequired,
	items: PropTypes.array.isRequired,
	kindColor: PropTypes.func.isRequired,
	onSelect: PropTypes.func.isRequired,
	T: PropTypes.object.isRequired,
	activeYear: PropTypes.number,
	phaseMeta: PropTypes.object,
	phases: PropTypes.array
};

export default function LifeTimeline ({ timeline, narrow, firstYear, lastYear, currentYear, activeYear, phases = [], phaseMeta = {}, kindColor, onSelect, T }) {
	const { lanes, items, next } = timeline;
	if (!items.length) return <Typography sx={{ fontSize: 12, color: T.ink2 }}>—</Typography>;
	return (
		<Box>
			<NextBanner next={next} currentYear={currentYear} color={next ? (next.kind === 'warn' ? kindColor('warn') : T.ink) : T.ink} T={T} />
			{narrow ? (
				<PhaseList items={items} currentYear={currentYear} activeYear={activeYear} phases={phases} phaseMeta={phaseMeta} kindColor={kindColor} onSelect={onSelect} T={T} />
			) : (
				<LaneChart lanes={lanes} firstYear={firstYear} lastYear={lastYear} currentYear={currentYear} activeYear={activeYear}
					phases={phases} phaseMeta={phaseMeta} kindColor={kindColor} onSelect={onSelect} T={T} />
			)}
		</Box>
	);
}

LifeTimeline.propTypes = {
	currentYear: PropTypes.number.isRequired,
	firstYear: PropTypes.number.isRequired,
	kindColor: PropTypes.func.isRequired,
	lastYear: PropTypes.number.isRequired,
	onSelect: PropTypes.func.isRequired,
	T: PropTypes.object.isRequired,
	timeline: PropTypes.shape({ lanes: PropTypes.array, items: PropTypes.array, next: PropTypes.object }).isRequired,
	activeYear: PropTypes.number,
	narrow: PropTypes.bool,
	phaseMeta: PropTypes.object,
	phases: PropTypes.array
};
