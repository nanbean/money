import React, { useEffect, useState, useMemo } from 'react';
import PropTypes from 'prop-types';
import { useDispatch, useSelector } from 'react-redux';

import {
	ResponsiveContainer, ComposedChart, Bar, Area, Line,
	XAxis, YAxis, Tooltip, ReferenceLine, ReferenceArea, CartesianGrid
} from 'recharts';

import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import useMediaQuery from '@mui/material/useMediaQuery';

import DesignPage from '../components/DesignPage';
import SortMenuButton from '../components/SortMenuButton';
import LifeTimeline from '../components/LifeTimeline';
import PlannerYearDetail from '../components/PlannerYearDetail';

import useT from '../hooks/useT';
import { sDisplay, sMono, fmtCurrency } from '../utils/designTokens';
import { buildLifeTimeline, timelineEventsInYear } from '../utils/lifeTimeline';
import { buildYearDetail, netWorthChange, firstYearFlowFactor } from '../utils/plannerYearDetail';

import { updateGeneralAction } from '../actions/couchdbSettingActions';
import { getLifetimeFlowAction } from '../actions/couchdbReportActions';

// 색은 dataviz 기본 범주 팔레트에서 역할별로 고정한다(라이트/다크 단계 각각 검증).
// 자산: 투자·연금·부채. 수입·지출: 기본 순서 1~7 을 한 스택 안에서 인접하게 쓴다.
// 개인연금(수입)과 연금 자산은 같은 청록으로 맞춘다.
const PALETTE = {
	light: { blue: '#257de0', orange: '#f47230', aqua: '#00b894', yellow: '#f2a600', magenta: '#ee7fac', green: '#008a17', violet: '#6a4ce2', red: '#ec4647' },
	dark: { blue: '#338ced', orange: '#e76624', aqua: '#00a888', yellow: '#d28e05', magenta: '#e24d8b', green: '#0aac23', violet: '#9887ef', red: '#eb6263' }
};

const ASSET_SERIES = [
	{ key: 'invest', label: '투자', hue: 'blue' },
	{ key: 'pension', label: '연금', hue: 'aqua' },
	{ key: 'debt', label: '부채', hue: 'red' }
];

const INCOME_SERIES = [
	{ key: 'work', label: '근로·퇴직', hue: 'blue', from: ['salary', 'lumpSum', 'other'] },
	{ key: 'publicPension', label: '공적연금', hue: 'orange', from: ['publicPension'] },
	{ key: 'privatePension', label: '개인연금', hue: 'aqua', from: ['privatePension'] }
];

const EXPENSE_SERIES = [
	{ key: 'living', label: '생활비', hue: 'yellow', from: ['living'] },
	{ key: 'taxIns', label: '세금·보험', hue: 'magenta', from: ['taxIns'] },
	{ key: 'debt', label: '대출', hue: 'green', from: ['debt'] },
	{ key: 'careEdu', label: '교육·의료·요양', hue: 'violet', from: ['education', 'medical', 'care'] }
];

const PHASES = {
	dual: { label: '맞벌이', opacity: 0.0 },
	single: { label: '외벌이', opacity: 0.04 },
	retired: { label: '은퇴', opacity: 0.08 },
	care: { label: '요양', opacity: 0.14 }
};

const pct = (v, digits = 1) => (typeof v === 'number' ? `${(v * 100).toFixed(digits)}%` : '—');

// 이벤트 라벨은 선 위에서 오른쪽 위로 비스듬히 쓴다. 오른쪽 끝 연도는 패널 밖으로 잘리므로
// 왼쪽 위로 뒤집어 쓴다.
const EventLabel = ({ viewBox, value, fill, flip }) => {
	if (!viewBox) return null;
	const { x, y } = viewBox;
	return (
		<g transform={`translate(${x},${y})`}>
			<text
				transform={flip ? 'rotate(45)' : 'rotate(-45)'}
				dx={flip ? -4 : 4}
				dy={-4}
				fontSize={10}
				fill={fill}
				textAnchor={flip ? 'end' : 'start'}
			>
				{value}
			</text>
		</g>
	);
};

EventLabel.propTypes = {
	fill: PropTypes.string,
	flip: PropTypes.bool,
	value: PropTypes.string,
	viewBox: PropTypes.object
};

const PhaseLabel = ({ viewBox, value, fill }) => {
	if (!viewBox || viewBox.width < 36) return null;
	return (
		<text x={viewBox.x + 6} y={viewBox.y + 14} fontSize={10} fill={fill}>{value}</text>
	);
};

PhaseLabel.propTypes = {
	fill: PropTypes.string,
	value: PropTypes.string,
	viewBox: PropTypes.object
};

const ChartTooltip = ({ active, payload, label, T, currency }) => {
	if (!active || !payload?.length) return null;
	const rows = payload.filter(p => p.value);
	return (
		<Box sx={{
			background: T.surf,
			padding: 1,
			border: `1px solid ${T.rule}`,
			borderRadius: '8px',
			minWidth: 180,
			boxShadow: '0 4px 12px rgba(0,0,0,0.18)'
		}}>
			<Typography sx={{ fontSize: 12, fontWeight: 600, color: T.ink, marginBottom: 0.5 }}>{label}</Typography>
			{rows.map(entry => (
				<Stack key={entry.dataKey} direction="row" spacing={1} alignItems="center" justifyContent="space-between">
					<Stack direction="row" spacing={0.5} alignItems="center">
						<Box sx={{ width: 8, height: 8, background: entry.color || entry.fill, borderRadius: '2px' }} />
						<Typography sx={{ fontSize: 11, color: T.ink2 }}>{entry.name}</Typography>
					</Stack>
					<Typography sx={{ ...sMono, fontSize: 11, color: T.ink }}>{fmtCurrency(entry.value, currency)}</Typography>
				</Stack>
			))}
			<Typography sx={{ fontSize: 10, color: T.ink2, marginTop: 0.5 }}>눌러서 상세 보기</Typography>
		</Box>
	);
};

ChartTooltip.propTypes = {
	active: PropTypes.bool,
	currency: PropTypes.string,
	label: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
	payload: PropTypes.array,
	T: PropTypes.object
};

const Legend = ({ items, T }) => (
	<Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.5 }}>
		{items.map(item => (
			<Stack key={item.label} direction="row" spacing={0.5} alignItems="center">
				<Box sx={{ width: item.line ? 12 : 8, height: item.line ? 2 : 8, background: item.color, borderRadius: item.line ? 0 : '2px' }} />
				<Typography sx={{ fontSize: 11, color: T.ink2 }}>{item.label}</Typography>
			</Stack>
		))}
	</Stack>
);

Legend.propTypes = {
	items: PropTypes.array,
	T: PropTypes.object
};

// 연속된 같은 구간을 [시작, 끝] 띠로 묶는다
const toBands = (rows, keyOf) => {
	const bands = [];
	for (const row of rows) {
		const key = keyOf(row);
		const last = bands[bands.length - 1];
		if (last && last.key === key) last.end = row.year;
		else bands.push({ key, start: row.year, end: row.year });
	}
	return bands;
};

// 계산 결과에서 재무 전환점을 찾는다. 시세가 바뀌면 같이 움직인다.
const findMilestones = (data, assumptions) => {
	const out = [];
	const debtLabels = new Set();
	data.forEach(d => (d.detail?.assets || []).forEach(([label, v]) => { if (/부채/.test(label) && v < 0) debtLabels.add(label); }));
	for (const label of debtLabels) {
		const has = (d) => (d.detail?.assets || []).some(([l, v]) => l === label && v < 0);
		const idx = data.findIndex((d, i) => i > 0 && has(data[i - 1]) && !has(d));
		if (idx > 0) out.push({ year: data[idx].year, label: `${label.replace(/\(부채\)/, '')} 완납`, kind: 'debt' });
	}
	(assumptions?.pensionStarts || []).forEach(p => out.push({ year: p.year, label: `${p.person} 연금 개시`, kind: 'pension', person: p.person }));
	data.filter(d => d.income?.lumpSum > 0).forEach(d => out.push({ year: d.year, label: '퇴직금', kind: 'income' }));
	let peakInvest = 0;
	for (const d of data) {
		const invest = d.assets?.invest || 0;
		peakInvest = Math.max(peakInvest, invest);
		if (peakInvest > 1e8 && invest < 1e7) { out.push({ year: d.year, label: '투자 소진', kind: 'warn' }); break; }
	}
	const care = data.find(d => d.expense?.care > 0);
	if (care) out.push({ year: care.year, label: '요양비 시작', kind: 'warn' });
	return out.sort((a, b) => a.year - b.year);
};

function LifetimePlanner () {
	const T = useT();
	const dispatch = useDispatch();
	const isNarrow = useMediaQuery('(max-width:600px)');

	const { data: flowData = [], events = [], assumptions = null } = useSelector((state) => state.lifetimePlannerFlow);
	const {
		currency: displayCurrency = 'KRW',
		exchangeRate,
		lifetimePlannerChartType = 'withInflation'
	} = useSelector((state) => state.settings);
	const valueMode = lifetimePlannerChartType === 'withoutInflation' ? 'nominal' : 'real';
	const currentYear = new Date().getFullYear();
	const [selectedYear, setSelectedYear] = useState(null);
	// 연도를 넘겨도 펼친 그룹은 유지한다 (같은 그룹을 해마다 비교하기 쉽게)
	const [expandedGroups, setExpandedGroups] = useState(() => new Set());
	const toggleGroup = (id) => setExpandedGroups((prev) => {
		const next = new Set(prev);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		return next;
	});

	useEffect(() => {
		dispatch(getLifetimeFlowAction());
	}, [dispatch]);

	const colors = PALETTE[T.dark ? 'dark' : 'light'];

	const rows = useMemo(() => flowData.map(d => {
		// 서버가 deflator 를 보내기 전 데이터는 명목/현재가치 비율로 대신한다
		const deflator = d.deflator || (d.amount ? d.amountInflation / d.amount : 1);
		const fx = displayCurrency === 'USD' && exchangeRate ? exchangeRate : 1;
		const scale = (v) => (v || 0) / (valueMode === 'real' ? deflator : 1) / fx;
		const sumOf = (group, keys) => keys.reduce((t, k) => t + (group?.[k] || 0), 0);
		const row = {
			year: d.year,
			net: scale(d.amountInflation),
			netFlow: scale(d.netFlow),
			hasBreakdown: !!d.assets,
			raw: d,
			scale
		};
		ASSET_SERIES.forEach(s => { row[`a_${s.key}`] = scale(d.assets?.[s.key]); });
		// sign 스택에서 0 은 양수 쪽으로 쌓여, 다 갚은 뒤의 부채 선이 자산 맨 위를 따라 그어졌다. 비워 둔다.
		if (!row.a_debt) row.a_debt = null;
		INCOME_SERIES.forEach(s => { row[`i_${s.key}`] = scale(sumOf(d.income, s.from)); });
		EXPENSE_SERIES.forEach(s => { row[`e_${s.key}`] = -scale(sumOf(d.expense, s.from)); });
		return row;
	}), [flowData, valueMode, displayCurrency, exchangeRate]);

	const milestones = useMemo(() => findMilestones(flowData, assumptions), [flowData, assumptions]);

	const phases = useMemo(() => toBands(flowData, d => {
		if (d.expense?.care > 0) return 'care';
		if (!d.detail) return 'dual';
		const salaries = d.detail.income.filter(([label, v]) => /Salary/.test(label) && v > 0).length;
		return salaries >= 2 ? 'dual' : salaries === 1 ? 'single' : 'retired';
	}), [flowData]);

	const timeline = useMemo(() => buildLifeTimeline({ events, milestones, currentYear }), [events, milestones, currentYear]);

	const summary = useMemo(() => {
		if (!rows.length) return null;
		const final = rows[rows.length - 1];
		const peak = rows.reduce((m, r) => (r.net > m.net ? r : m), rows[0]);
		const worst = rows.reduce((m, r) => (r.netFlow < m.netFlow ? r : m), rows[0]);
		const depleted = rows.find(r => r.net < 0);
		const investOut = milestones.find(m => m.label === '투자 소진');
		return {
			final,
			finalNominal: final.raw.amountInflation,
			peak,
			worst,
			depleteYear: depleted?.year || null,
			investOutYear: investOut?.year || null
		};
	}, [rows, milestones]);

	if (!flowData.length) {
		return <DesignPage title="Lifetime Planner" titleKo="평생계획" loading />;
	}

	const hasBreakdown = rows[0].hasBreakdown;
	const activeYear = selectedYear ?? currentYear;
	const activeIndex = Math.max(0, rows.findIndex(r => r.year === activeYear));
	const active = rows[activeIndex];

	const panelSx = {
		background: T.surf,
		border: `1px solid ${T.rule}`,
		borderRadius: '16px',
		padding: { xs: '16px', md: '20px' },
		color: T.ink
	};
	const titleSx = { ...sDisplay, fontSize: 16, fontWeight: 700, color: T.ink, margin: 0 };
	const subSx = { color: T.ink2, fontWeight: 400, fontSize: 12 };
	const gridStroke = T.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
	const bandFill = T.dark ? '#ffffff' : '#000000';
	const yAxisProps = {
		tick: { fontSize: 10, fill: T.ink2 },
		tickFormatter: (v) => fmtCurrency(v, displayCurrency),
		axisLine: false,
		tickLine: false,
		width: isNarrow ? 48 : 64
	};
	const xAxisProps = {
		dataKey: 'year',
		tick: { fontSize: 11, fill: T.ink2 },
		axisLine: { stroke: T.rule },
		tickLine: false
	};
	const firstYear = rows[0].year;
	const lastYear = rows[rows.length - 1].year;
	const flipFromYear = lastYear - (lastYear - firstYear) * 0.15;
	const kindColor = (kind) => ({
		debt: colors.green,
		pension: colors.aqua,
		income: colors.blue,
		warn: colors.red,
		expense: colors.yellow,
		retire: colors.violet,
		end: T.ink2,
		life: T.ink2
	}[kind] || T.ink2);
	const onChartClick = (e) => { if (e?.activeLabel) setSelectedYear(Number(e.activeLabel)); };
	const tooltip = <Tooltip content={<ChartTooltip T={T} currency={displayCurrency} />} cursor={{ fill: T.surf2 }} />;

	// 같은 해의 전환점은 선 하나, 라벨 하나로 합친다
	const milestoneGroups = Object.values(milestones.reduce((acc, m) => {
		(acc[m.year] = acc[m.year] || { year: m.year, labels: [], kind: m.kind }).labels.push(m.label);
		return acc;
	}, {}));

	// 막대가 없는 차트는 연도가 점이라 다음 구간 시작 연도까지 이어 그려야 틈이 없다.
	// 막대가 있는 차트는 연도가 칸이고 x1 은 칸 왼쪽, x2 는 칸 오른쪽이라 구간 마지막 연도까지만 그린다.
	// 그러지 않으면 경계 연도 한 칸에 두 띠가 겹친다.
	const phaseAreas = (banded) => phases.map((p, i) => ({ ...p, to: banded ? p.end : phases[i + 1]?.start ?? p.end })).filter(p => PHASES[p.key].opacity > 0).map(p => (
		<ReferenceArea key={`ph-${p.start}`} x1={p.start} x2={p.to} fill={bandFill} fillOpacity={PHASES[p.key].opacity} strokeOpacity={0}
			label={<PhaseLabel value={PHASES[p.key].label} fill={T.ink2} />}
		/>
	));
	const milestoneLines = milestoneGroups.map(g => (
		<ReferenceLine key={`ms-${g.year}`} x={g.year} stroke={kindColor(g.kind)} strokeDasharray="4 3"
			label={isNarrow ? undefined : <EventLabel value={g.labels.join(' · ')} fill={T.ink2} flip={g.year > flipFromYear} />}
		/>
	));
	const selectedLine = <ReferenceLine x={activeYear} stroke={T.ink} strokeOpacity={0.35} strokeWidth={2} />;

	const safe = !summary.depleteYear;
	const heroBg = T.dark
		? 'linear-gradient(135deg, #15151c 0%, #1d1d26 100%)'
		: `linear-gradient(135deg, ${T.acc.hero} 0%, ${T.acc.deep} 100%)`;
	const heroInk = '#ffffff';
	const heroDim = T.dark ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.7)';
	const heroDivider = T.dark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.18)';
	const modeLabel = valueMode === 'real' ? '현재가치' : '명목';
	const starts = assumptions?.pensionStarts || [];

	const kpis = [
		{ label: 'Peak · 최고점', value: fmtCurrency(summary.peak.net, displayCurrency), sub: String(summary.peak.year) },
		{ label: 'Investments · 투자 소진', value: summary.investOutYear ? String(summary.investOutYear) : '없음', sub: summary.investOutYear ? `${summary.investOutYear - currentYear}년 뒤` : `${lastYear}년까지` },
		{ label: 'Worst year · 최대 적자', value: fmtCurrency(summary.worst.netFlow, displayCurrency), sub: String(summary.worst.year) },
		{ label: 'Pension · 연금 개시', value: starts.map(p => p.year).join(' · ') || '—', sub: starts.map(p => p.person).join(' · ') }
	];

	const assumptionText = assumptions && [
		`물가 ${pct(assumptions.inflation)}`,
		`주식 ${pct(assumptions.stockReturn)} (세후 ${pct(assumptions.stockReturnAfterTax)})`,
		`연금 ${pct(assumptions.pensionReturn)}`,
		`대출 ${pct(assumptions.loanRate, 2)}`
	].join(' · ');

	const activeEvents = timelineEventsInYear(timeline.items, active.year);
	const prevRow = rows[activeIndex - 1];
	const yearDetail = buildYearDetail(active.raw, prevRow?.raw);
	// 순자산 변화 분해는 명목값으로 계산해 그해 기준으로 환산한다 (netWorthChange 주석 참고)
	const nwChange = prevRow ? netWorthChange({
		prevNet: prevRow.raw.amountInflation,
		net: active.raw.amountInflation,
		prevFlow: prevRow.raw.netFlow,
		principal: yearDetail.principal,
		flowFactor: prevRow.year === currentYear ? firstYearFlowFactor(new Date().getMonth() + 1) : 1
	}) : null;
	const activePhase = phases.find(p => active.year >= p.start && active.year <= p.end);
	const ages = (timeline.people || []).map(p => `${p.name} ${active.year - p.birthYear}세`);
	const signedMoney = (v) => `${v >= 0 ? '+' : '−'}${fmtCurrency(Math.abs(active.scale(v)), displayCurrency)}`;

	return (
		<DesignPage title="Lifetime Planner" titleKo="평생계획">
			<Stack spacing={2}>
				{/* Hero */}
				<Box sx={{
					position: 'relative',
					overflow: 'hidden',
					background: heroBg,
					borderRadius: '20px',
					padding: { xs: '20px', md: '28px' },
					color: heroInk
				}}>
					<Box sx={{
						position: 'absolute', top: -100, right: -100, width: 360, height: 360, borderRadius: '50%',
						background: `radial-gradient(circle, ${T.acc.bright}55 0%, transparent 70%)`, pointerEvents: 'none'
					}}/>
					<Box sx={{ position: 'relative', minWidth: 0 }}>
						<Typography sx={{ fontSize: 11, color: heroDim, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 600 }}>
							Final value · 최종 자산 ({summary.final.year}, {modeLabel})
						</Typography>
						<Typography sx={{
							...sDisplay, fontSize: { xs: 32, sm: 42, md: 52 }, fontWeight: 700, lineHeight: 1, marginTop: '12px',
							color: summary.final.net < 0 ? '#fb7185' : heroInk, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
						}}>
							{fmtCurrency(summary.final.net, displayCurrency)}
						</Typography>
						<Stack direction="row" spacing={1} alignItems="center" sx={{ marginTop: 1.5, flexWrap: 'wrap', rowGap: 1 }}>
							<Box sx={{
								display: 'inline-flex', alignItems: 'center', padding: '4px 12px', borderRadius: '999px',
								background: safe ? 'rgba(16,185,129,0.18)' : 'rgba(239,68,68,0.22)',
								color: safe ? '#34d399' : '#fb7185', fontSize: 12, fontWeight: 600, ...sMono
							}}>
								{safe ? 'No depletion projected · 고갈 없음' : `Depletes ${summary.depleteYear} · ${summary.depleteYear - currentYear}y away`}
							</Box>
							{valueMode === 'real' && (
								<Typography sx={{ ...sMono, fontSize: 12, color: heroDim }}>명목 {fmtCurrency(summary.finalNominal, displayCurrency)}</Typography>
							)}
						</Stack>
					</Box>
					<Box sx={{
						display: 'grid',
						gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)' },
						gap: { xs: 1.5, md: 3 },
						marginTop: { xs: '20px', md: '28px' },
						position: 'relative'
					}}>
						{kpis.map((s, i) => (
							<Box key={s.label} sx={{
								borderLeft: { xs: 'none', md: i > 0 ? `1px solid ${heroDivider}` : 'none' },
								paddingLeft: { xs: 0, md: i > 0 ? '24px' : 0 },
								minWidth: 0
							}}>
								<Typography sx={{ fontSize: 11, color: heroDim, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 500 }}>{s.label}</Typography>
								<Typography sx={{
									...sDisplay, ...sMono, fontSize: { xs: 16, md: 22 }, fontWeight: 700, marginTop: '6px', color: heroInk,
									overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
								}}>
									{s.value}
								</Typography>
								<Typography sx={{ ...sMono, fontSize: 11, color: heroDim, marginTop: '2px' }}>{s.sub}</Typography>
							</Box>
						))}
					</Box>
					{assumptionText && (
						<Typography sx={{ position: 'relative', fontSize: 11, color: heroDim, marginTop: { xs: '16px', md: '20px' } }}>
							가정 · {assumptionText}
						</Typography>
					)}
				</Box>

				{/* Asset mix */}
				<Box sx={panelSx}>
					<Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ marginBottom: 1, flexWrap: 'wrap', rowGap: 1 }}>
						<Typography sx={titleSx}>
							Assets
							<Box component="span" sx={subSx}> · 자산 구성 ({modeLabel})</Box>
						</Typography>
						<SortMenuButton
							value={valueMode === 'real' ? 'withInflation' : 'withoutInflation'}
							onChange={(v) => dispatch(updateGeneralAction('lifetimePlannerChartType', v))}
							options={[
								{ value: 'withInflation', label: '현재가치 · Real' },
								{ value: 'withoutInflation', label: '명목 · Nominal' }
							]}
						/>
					</Stack>
					<Legend T={T} items={[
						...(hasBreakdown ? ASSET_SERIES.map(s => ({ label: s.label, color: colors[s.hue] })) : []),
						{ label: '순자산', color: T.ink, line: true }
					]} />
					<Box sx={{ width: '100%', height: isNarrow ? 260 : 360, marginTop: 1, '& svg': { overflow: 'visible' } }}>
						<ResponsiveContainer>
							<ComposedChart data={rows} stackOffset="sign" onClick={onChartClick} margin={{ top: isNarrow ? 10 : 90, right: 10, left: 0, bottom: 5 }}>
								<CartesianGrid vertical={false} stroke={gridStroke} />
								{phaseAreas(false)}
								<XAxis {...xAxisProps} />
								<YAxis {...yAxisProps} />
								{tooltip}
								<ReferenceLine y={0} stroke={T.rule} />
								{hasBreakdown && ASSET_SERIES.map(s => (
									<Area key={s.key} dataKey={`a_${s.key}`} name={s.label} stackId="a" type="linear"
										stroke={colors[s.hue]} strokeWidth={1} fill={colors[s.hue]} fillOpacity={0.55} isAnimationActive={false} />
								))}
								<Line dataKey="net" name="순자산" stroke={T.ink} strokeWidth={2} dot={false} type="monotone" isAnimationActive={false} />
								{milestoneLines}
								{selectedLine}
							</ComposedChart>
						</ResponsiveContainer>
					</Box>
				</Box>

				{/* Income & spending */}
				<Box sx={panelSx}>
					<Typography sx={{ ...titleSx, marginBottom: 1 }}>
						Cash flow
						<Box component="span" sx={subSx}> · 수입(위)·지출(아래) ({modeLabel})</Box>
					</Typography>
					<Legend T={T} items={[
						...(hasBreakdown ? [...INCOME_SERIES, ...EXPENSE_SERIES].map(s => ({ label: s.label, color: colors[s.hue] })) : []),
						{ label: '순현금흐름', color: T.ink, line: true }
					]} />
					<Box sx={{ width: '100%', height: isNarrow ? 240 : 300, marginTop: 1 }}>
						<ResponsiveContainer>
							<ComposedChart data={rows} stackOffset="sign" onClick={onChartClick} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
								<CartesianGrid vertical={false} stroke={gridStroke} />
								{phaseAreas(true)}
								<XAxis {...xAxisProps} />
								<YAxis {...yAxisProps} />
								{tooltip}
								<ReferenceLine y={0} stroke={T.rule} />
								{hasBreakdown && [...INCOME_SERIES.map(s => ['i', s]), ...EXPENSE_SERIES.map(s => ['e', s])].map(([p, s]) => (
									<Bar key={`${p}_${s.key}`} dataKey={`${p}_${s.key}`} name={s.label} stackId="s" fill={colors[s.hue]} isAnimationActive={false} />
								))}
								<Line dataKey="netFlow" name="순현금흐름" stroke={T.ink} strokeWidth={2} dot={false} type="monotone" isAnimationActive={false} />
								{selectedLine}
							</ComposedChart>
						</ResponsiveContainer>
					</Box>
				</Box>

				{/* Year detail */}
				<Box sx={panelSx}>
					<Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ marginBottom: 1.5 }}>
						<Typography sx={titleSx}>
							{active.year}
							<Box component="span" sx={subSx}> · 연도별 상세 ({modeLabel}) · 차트를 눌러 연도 선택</Box>
						</Typography>
						<Stack direction="row">
							<IconButton size="small" disabled={activeIndex <= 0} onClick={() => setSelectedYear(rows[activeIndex - 1].year)} sx={{ color: T.ink2 }}>
								<ChevronLeftIcon sx={{ fontSize: 18 }} />
							</IconButton>
							<IconButton size="small" disabled={activeIndex >= rows.length - 1} onClick={() => setSelectedYear(rows[activeIndex + 1].year)} sx={{ color: T.ink2 }}>
								<ChevronRightIcon sx={{ fontSize: 18 }} />
							</IconButton>
						</Stack>
					</Stack>
					{(activePhase || ages.length > 0) && (
						<Typography sx={{ fontSize: 12, color: T.ink2, marginTop: -1, marginBottom: 1 }}>
							{[activePhase && PHASES[activePhase.key].label, ...ages].filter(Boolean).join(' · ')}
						</Typography>
					)}
					<Stack direction="row" spacing={2} sx={{ marginBottom: nwChange ? 0.5 : 1.5, flexWrap: 'wrap', rowGap: 0.5 }}>
						<Typography sx={{ ...sMono, fontSize: 13, color: T.ink }}>순자산 {fmtCurrency(active.net, displayCurrency)}</Typography>
						{nwChange && (
							<Typography sx={{ ...sMono, fontSize: 13, color: nwChange.change >= 0 ? T.pos : T.neg }}>전년 대비 {signedMoney(nwChange.change)}</Typography>
						)}
						<Typography sx={{ ...sMono, fontSize: 13, color: active.netFlow >= 0 ? T.pos : T.neg }}>
							현금흐름 {active.netFlow >= 0 ? '+' : ''}{fmtCurrency(active.netFlow, displayCurrency)}
						</Typography>
					</Stack>
					{nwChange && (
						<Typography sx={{ ...sMono, fontSize: 11, color: T.ink2, marginBottom: 1.5 }}
							title="시트는 전년 저축(적자)을 다음 해 자산에 더하고, 대출 원금은 그해 부채를 줄인다. 투자수익 등은 나머지를 역산한 값(세금·인출 효과 포함).">
							= {[
								`전년 현금흐름 ${signedMoney(nwChange.fromFlow)}`,
								nwChange.principal ? `원금 상환 ${signedMoney(nwChange.principal)}` : null,
								`투자수익 등 ${signedMoney(nwChange.other)}`
							].filter(Boolean).join(' · ')}
						</Typography>
					)}
					{activeEvents.length > 0 && (
						<Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, marginBottom: 1.5 }}>
							{activeEvents.map((e, i) => (
								<Box key={i} sx={{ padding: '2px 8px', borderRadius: '999px', border: `1px solid ${kindColor(e.kind)}`, color: T.ink, fontSize: 11 }}>{e.label}</Box>
							))}
						</Stack>
					)}
					{hasBreakdown ? (
						<PlannerYearDetail detail={yearDetail} expanded={expandedGroups} onToggle={toggleGroup}
							scale={active.scale} currency={displayCurrency} colors={colors} T={T} />
					) : (
						<Typography sx={{ fontSize: 12, color: T.ink2 }}>항목별 상세는 다음 플래너 갱신 후 표시됩니다.</Typography>
					)}
				</Box>

				{/* Timeline */}
				<Box sx={panelSx}>
					<Typography sx={{ ...titleSx, marginBottom: 1.5 }}>
						Milestones
						<Box component="span" sx={subSx}> · 주요 이벤트</Box>
					</Typography>
					<LifeTimeline
						timeline={timeline}
						narrow={isNarrow}
						firstYear={firstYear}
						lastYear={lastYear}
						currentYear={currentYear}
						activeYear={activeYear}
						phases={phases.map((p, i) => ({ ...p, to: phases[i + 1]?.start ?? p.end }))}
						phaseMeta={PHASES}
						kindColor={kindColor}
						onSelect={setSelectedYear}
						T={T}
					/>
				</Box>
			</Stack>
		</DesignPage>
	);
}

export default LifetimePlanner;
