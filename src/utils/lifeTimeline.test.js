import { buildLifeTimeline, timelineEventsInYear, assignRows, FINANCE_LANE, EXPENSE_LANE } from './lifeTimeline';

// 2026-12 플래너 시트 실제 이벤트
const events = [
	{ year: 2029, type: 'expense', row: '김심은대학', label: '입학' },
	{ year: 2032, type: 'expense', row: '김심은대학', label: '졸업' },
	{ year: 2032, type: 'expense', row: '김현지대학', label: '입학' },
	{ year: 2035, type: 'expense', row: '김현지대학', label: '졸업' },
	{ year: 2036, type: 'year', label: '김정심:은퇴' },
	{ year: 2043, type: 'year', label: '김정심:국민연금시작' },
	{ year: 2045, type: 'year', label: '오은미:은퇴' },
	{ year: 2047, type: 'year', label: '오은미:공무원연금시작' },
	{ year: 2048, type: 'year', label: '김정심:70' },
	{ year: 2052, type: 'year', label: '오은미:70' },
	{ year: 2058, type: 'year', label: '김정심:80' },
	{ year: 2062, type: 'year', label: '오은미:80' },
	{ year: 2069, type: 'year', label: '김정심:90,사망' },
	{ year: 2072, type: 'year', label: '오은미:90,사망' }
];
const milestones = [
	{ year: 2036, label: '교직원공제회대출 완납', kind: 'debt' },
	{ year: 2036, label: '퇴직금', kind: 'income' },
	{ year: 2045, label: '주택융자금 완납', kind: 'debt' },
	{ year: 2045, label: '퇴직금', kind: 'income' },
	{ year: 2048, label: '김정심 연금 개시', kind: 'pension', person: '김정심' },
	{ year: 2050, label: '오은미 연금 개시', kind: 'pension', person: '오은미' },
	{ year: 2063, label: '투자 소진', kind: 'warn' },
	{ year: 2067, label: '요양비 시작', kind: 'warn' }
];

describe('buildLifeTimeline', () => {
	const { lanes, items, next } = buildLifeTimeline({ events, milestones, currentYear: 2026 });
	const lane = (key) => lanes.find(l => l.key === key);
	const labels = (key) => lane(key).items.map(i => `${i.year}${i.endYear ? `-${i.endYear}` : ''} ${i.label}${i.age != null ? ` (${i.age})` : ''}`);

	it('사람 → 교육·지출 → 재무 순으로 줄을 만든다', () => {
		expect(lanes.map(l => l.key)).toEqual(['김정심', '오은미', EXPENSE_LANE, FINANCE_LANE]);
	});

	it('나이 표시는 빼고, 퇴직금은 은퇴에 붙이고, 개인연금 개시를 사람 줄에 넣는다', () => {
		expect(labels('김정심')).toEqual([
			'2036 은퇴 · 퇴직금 (58)',
			'2043 국민연금 시작 (65)',
			'2048 개인연금 개시 (70)',
			'2069 사망 (90)'
		]);
		expect(labels('오은미')).toEqual([
			'2045 은퇴 · 퇴직금 (63)',
			'2047 공무원연금 시작 (65)',
			'2050 개인연금 개시 (68)',
			'2072 사망 (90)'
		]);
	});

	it('줄 항목에도 툴팁용 title 이 있다', () => {
		expect(lane('김정심').items[0].title).toBe('김정심 은퇴 · 퇴직금');
		expect(lane(FINANCE_LANE).items[0].title).toBe('교직원공제회대출 완납');
	});

	it('입학·졸업은 기간 하나로 합친다', () => {
		expect(labels(EXPENSE_LANE)).toEqual(['2029-2032 김심은 대학', '2032-2035 김현지 대학']);
	});

	it('재무 줄에는 완납·경고만 남는다', () => {
		expect(labels(FINANCE_LANE)).toEqual(['2036 교직원공제회대출 완납', '2045 주택융자금 완납', '2063 투자 소진', '2067 요양비 시작']);
		expect(lane(FINANCE_LANE).items.filter(i => i.kind === 'warn').length).toBe(2);
	});

	it('다음 이벤트는 올해 이후 첫 항목', () => {
		expect(next.title).toBe('김심은 대학');
		expect(next.year).toBe(2029);
		expect(items.length).toBe(14);
	});

	it('같은 해에 이미 연금 항목이 있으면 개인연금 개시를 넣지 않는다', () => {
		const r = buildLifeTimeline({
			events: [{ year: 2043, type: 'year', label: '김정심:국민연금시작' }],
			milestones: [{ year: 2043, label: '김정심 연금 개시', kind: 'pension', person: '김정심' }]
		});
		expect(r.lanes[0].items.map(i => i.label)).toEqual(['국민연금 시작']);
	});

	it('은퇴하는 사람이 없는 해의 퇴직금은 재무 줄로 간다', () => {
		const r = buildLifeTimeline({ milestones: [{ year: 2040, label: '퇴직금', kind: 'income' }] });
		expect(r.lanes.map(l => l.key)).toEqual([FINANCE_LANE]);
	});
});

describe('timelineEventsInYear', () => {
	const { items } = buildLifeTimeline({ events, milestones, currentYear: 2026 });
	it('기간은 시작·끝 해에만 나온다', () => {
		expect(timelineEventsInYear(items, 2029).map(e => e.label)).toEqual(['김심은 대학 시작']);
		expect(timelineEventsInYear(items, 2030)).toEqual([]);
		expect(timelineEventsInYear(items, 2032).map(e => e.label)).toEqual(['김심은 대학 끝', '김현지 대학 시작']);
		expect(timelineEventsInYear(items, 2036).map(e => e.label).sort()).toEqual(['교직원공제회대출 완납', '김정심 은퇴 · 퇴직금'].sort());
	});
});

describe('assignRows', () => {
	it('겹치는 라벨은 다음 줄로 내린다', () => {
		expect(assignRows([{ start: 0, end: 100 }, { start: 50, end: 150 }, { start: 120, end: 200 }, { start: 160, end: 220 }])).toEqual([0, 1, 0, 1]);
	});
});
