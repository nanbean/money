import { buildYearDetail, classifyPlannerItem, netWorthChange, firstYearFlowFactor } from './plannerYearDetail';

// 2026-12 플래너 시트 실제 값 (명목)
const y2026 = { detail: { assets: [['주택융자금(부채)', -390000000], ['교직원공제회대출(부채)', -107600000], ['IRP', 47920979]] } };
const y2027 = {
	detail: {
		income: [['Kim Salary', 136413000], ['Oh Salary', 72000000], ['성과급', 25641300]],
		expense: [['생활비', 59450000], ['김심은학원비', 20500000], ['주택융자금(이자)', 23478000], ['교직원공제회대출(원리금)', 13663645], ['김정심근로소득세금', 32919005], ['김정심의료보험', 5548320]],
		assets: [['주택융자금(투자)', 473555329], ['주택융자금(부채)', -390000000], ['교직원공제회대출(부채)', -99070774], ['IRP', 47920979]]
	}
};
const y2035 = { detail: { assets: [['교직원공제회대출(부채)', -13000000]] } };
const y2036 = { detail: { expense: [['주택융자금(상환)', 39000000], ['교직원공제회대출(원리금)', 13663645]], assets: [['주택융자금(부채)', -351000000]] } };

const groupOf = (section, key) => section.groups.find(g => g.key === key);

describe('buildYearDetail', () => {
	const d = buildYearDetail(y2027, y2026);

	it('원리금은 부채가 줄어든 만큼 원금, 나머지는 이자로 나눈다', () => {
		expect(groupOf(d.expense, 'principal').items).toEqual([['교직원공제회대출 원금', 107600000 - 99070774]]);
		expect(groupOf(d.expense, 'debt').items).toContainEqual(['교직원공제회대출(이자)', 13663645 - (107600000 - 99070774)]);
		expect(d.principal).toBe(8529226);
	});

	it('지출 합은 시트 합계 그대로 (원금 포함)', () => {
		expect(d.expense.total).toBe(59450000 + 20500000 + 23478000 + 13663645 + 32919005 + 5548320);
	});

	it('차트와 같은 그룹으로 묶는다', () => {
		expect(d.income.groups.map(g => [g.key, g.total])).toEqual([['work', 136413000 + 72000000 + 25641300]]);
		expect(d.expense.groups.map(g => g.key)).toEqual(['living', 'taxIns', 'debt', 'careEdu', 'principal']);
		expect(groupOf(d.expense, 'taxIns').items.map(i => i[0])).toEqual(['김정심근로소득세금', '김정심의료보험']);
		expect(d.assets.groups.map(g => g.key)).toEqual(['invest', 'pension', 'debt']);
		expect(d.assets.total).toBe(473555329 - 390000000 - 99070774 + 47920979);
	});

	it('(상환) 은 전액 원금, 다 갚은 해의 원리금은 전년 잔액이 원금', () => {
		const r = buildYearDetail(y2036, y2035);
		expect(groupOf(r.expense, 'principal').items).toEqual([['주택융자금 원금', 39000000], ['교직원공제회대출 원금', 13000000]]);
		expect(groupOf(r.expense, 'debt').items).toEqual([['교직원공제회대출(이자)', 663645]]);
	});

	it('전년 데이터가 없으면 원리금을 나누지 않는다', () => {
		const r = buildYearDetail(y2027, null);
		expect(r.principal).toBe(0);
		expect(groupOf(r.expense, 'debt').items).toContainEqual(['교직원공제회대출(원리금)', 13663645]);
	});
});

describe('classifyPlannerItem', () => {
	it('서버 분류와 같다', () => {
		expect(classifyPlannerItem('income', '국민연금')).toBe('publicPension');
		expect(classifyPlannerItem('income', '교보생명연금보험')).toBe('privatePension');
		expect(classifyPlannerItem('income', '퇴직금')).toBe('lumpSum');
		expect(classifyPlannerItem('expense', '김정심요양비')).toBe('care');
		expect(classifyPlannerItem('expense', '자동차구입')).toBe('living');
		expect(classifyPlannerItem('assets', 'IRP오은미')).toBe('pension');
	});
});

describe('netWorthChange', () => {
	it('변화 = 전년 현금흐름 × 비율 + 원금 + 나머지', () => {
		const r = netWorthChange({ prevNet: 881479925, net: 1308227721, prevFlow: 326144252, principal: 39000000 });
		expect(r.change).toBe(426747796);
		expect(r.other).toBe(426747796 - 326144252 - 39000000);
	});
	it('12월에는 올해 현금흐름이 내년 자산에 반영되지 않는다', () => {
		expect(firstYearFlowFactor(12)).toBe(0);
		expect(firstYearFlowFactor(6)).toBe(0.5);
	});
	it('전년이 없으면 null', () => {
		expect(netWorthChange({ prevNet: null, net: 1 })).toBeNull();
	});
});
