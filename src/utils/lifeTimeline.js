// 평생계획 Milestones 를 사람별 줄(lane)로 정리한다.
//
// 입력
//   events     시트 이벤트. { year, type: 'year', label: '김정심:은퇴' | '김정심:70' | '김정심:90,사망' }
//              또는 { year, type: 'expense', row: '김심은대학', label: '입학' }
//   milestones 계산 전환점 (LifetimePlanner findMilestones). { year, label, kind, person? }
//
// 정리 규칙
//   - '이름:70' 같은 나이 표시는 항목으로 내지 않고 출생연도를 잡는 데만 쓴다.
//   - 같은 row 의 지출 이벤트 두 개(입학·졸업)는 기간 하나로 합친다.
//   - 계산된 연금 개시(개인연금 인출 시작)는 그 사람 줄에 '개인연금 개시' 로 넣는다.
//     같은 해에 이미 연금 항목이 있으면 중복이라 넣지 않는다.
//   - 퇴직금은 같은 해에 은퇴하는 사람의 은퇴 항목에 붙인다.
//   - 같은 줄·같은 해의 점 항목은 하나로 합친다.

export const FINANCE_LANE = '재무';
export const EXPENSE_LANE = '교육·지출';

const KIND_PRIORITY = ['warn', 'retire', 'pension', 'debt', 'income', 'expense', 'end', 'life'];

const prettify = (text) => String(text).trim().replace(/([^\s])(시작|개시|종료|졸업|입학)$/, '$1 $2');
const prettyRow = (row) => String(row).trim().replace(/([^\s])(대학|고등학교|중학교|유치원)$/, '$1 $2');

const kindOf = (label) => {
	if (/사망/.test(label)) return 'end';
	if (/은퇴/.test(label)) return 'retire';
	if (/연금/.test(label)) return 'pension';
	return 'life';
};

const median = (list) => {
	if (!list.length) return null;
	const s = [...list].sort((a, b) => a - b);
	return s[Math.floor((s.length - 1) / 2)];
};

export const buildLifeTimeline = ({ events = [], milestones = [], currentYear } = {}) => {
	const lanes = new Map();
	const laneOf = (key) => {
		if (!lanes.has(key)) lanes.set(key, { key, label: key, person: false, items: [], birthAnchors: [] });
		return lanes.get(key);
	};

	// 1. 사람 이벤트
	events.filter(e => e.type === 'year').forEach((e) => {
		const text = String(e.label || '');
		const sep = text.indexOf(':');
		const lane = laneOf(sep > 0 ? text.slice(0, sep) : FINANCE_LANE);
		if (sep > 0) lane.person = true;
		const parts = (sep > 0 ? text.slice(sep + 1) : text).split(',').map(s => s.trim()).filter(Boolean);
		const ageParts = parts.filter(p => /^\d+$/.test(p)).map(Number);
		ageParts.forEach(age => lane.birthAnchors.push(e.year - age));
		parts.filter(p => !/^\d+$/.test(p)).forEach((p) => {
			const label = prettify(p);
			lane.items.push({ year: e.year, labels: [label], kind: kindOf(label), age: ageParts[0] ?? null });
		});
	});

	// 2. 지출 이벤트 (row 별로 기간 하나)
	const byRow = new Map();
	events.filter(e => e.type !== 'year').forEach((e) => {
		const key = e.row || '';
		if (!byRow.has(key)) byRow.set(key, []);
		byRow.get(key).push(e);
	});
	byRow.forEach((list, row) => {
		const lane = laneOf(EXPENSE_LANE);
		const years = [...new Set(list.map(e => e.year))].sort((a, b) => a - b);
		if (row && list.length === 2 && years.length === 2) {
			lane.items.push({ year: years[0], endYear: years[1], labels: [prettyRow(row)], kind: 'expense', age: null });
			return;
		}
		list.forEach(e => lane.items.push({
			year: e.year,
			labels: [row ? `${prettyRow(row)} ${prettify(e.label)}` : prettify(e.label)],
			kind: 'expense',
			age: null
		}));
	});

	// 3. 계산 전환점
	const personLanes = () => [...lanes.values()].filter(l => l.person);
	milestones.forEach((m) => {
		if (m.kind === 'pension' && m.person && lanes.has(m.person)) {
			const lane = lanes.get(m.person);
			const dup = lane.items.some(i => i.year === m.year && i.kind === 'pension');
			if (!dup) lane.items.push({ year: m.year, labels: ['개인연금 개시'], kind: 'pension', age: null });
			return;
		}
		if (m.kind === 'income' && /퇴직금/.test(m.label)) {
			const retire = personLanes().map(l => l.items.find(i => i.year === m.year && i.kind === 'retire')).find(Boolean);
			if (retire) {
				retire.labels.push(m.label);
				return;
			}
		}
		laneOf(FINANCE_LANE).items.push({ year: m.year, labels: [m.label], kind: m.kind, age: null });
	});

	// 4. 같은 해 점 항목 합치기, 나이 채우기
	const result = [];
	const people = [];
	lanes.forEach((lane) => {
		const birth = median(lane.birthAnchors);
		if (lane.person && birth != null) people.push({ name: lane.label, birthYear: birth });
		const merged = [];
		[...lane.items].sort((a, b) => a.year - b.year).forEach((item) => {
			const prev = merged.find(m => m.year === item.year && !m.endYear && !item.endYear);
			if (prev) {
				prev.labels.push(...item.labels);
				if (KIND_PRIORITY.indexOf(item.kind) < KIND_PRIORITY.indexOf(prev.kind)) prev.kind = item.kind;
				prev.age = prev.age ?? item.age;
				return;
			}
			merged.push({ ...item, labels: [...item.labels] });
		});
		merged.forEach((item) => {
			if (item.age == null && birth != null && lane.person) item.age = item.year - birth;
			item.lane = lane.key;
			item.label = item.labels.join(' · ');
			item.title = lane.person ? `${lane.label} ${item.label}` : item.label;
		});
		if (merged.length) result.push({ key: lane.key, label: lane.label, person: lane.person, items: merged });
	});

	// 줄 순서: 사람 → 교육·지출 → 재무
	const rank = (l) => (l.person ? 0 : l.key === EXPENSE_LANE ? 1 : 2);
	result.sort((a, b) => rank(a) - rank(b));

	const items = result.flatMap(l => l.items)
		.sort((a, b) => a.year - b.year || (a.endYear || a.year) - (b.endYear || b.year));
	const next = currentYear == null ? null : (items.find(i => i.year >= currentYear) || null);
	return { lanes: result, items, next, people };
};

// 그 해에 걸린 항목 (연도별 상세 칩). 기간 항목은 시작·끝 해에만 낸다.
export const timelineEventsInYear = (items, year) => items.flatMap((i) => {
	if (i.endYear) {
		if (i.year === year) return [{ label: `${i.title} 시작`, kind: i.kind }];
		if (i.endYear === year) return [{ label: `${i.title} 끝`, kind: i.kind }];
		return [];
	}
	return i.year === year ? [{ label: i.title, kind: i.kind }] : [];
});

// 겹치지 않게 줄(row)을 나눈다. spans: [{ start, end }] (px, start 기준 정렬 불필요). 반환: 각 span 의 row.
export const assignRows = (spans, gap = 8) => {
	const order = spans.map((s, i) => i).sort((a, b) => spans[a].start - spans[b].start);
	const rowEnds = [];
	const rows = new Array(spans.length).fill(0);
	order.forEach((i) => {
		const { start, end } = spans[i];
		let r = rowEnds.findIndex(e => e + gap <= start);
		if (r < 0) {
			r = rowEnds.length;
			rowEnds.push(end);
		} else {
			rowEnds[r] = end;
		}
		rows[i] = r;
	});
	return rows;
};
