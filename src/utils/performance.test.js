import { getAccountInvestmentPerformance, getAccountPerformance } from './performance';

describe('getAccountInvestmentPerformance', () => {
	const buy = (quantity, price) => ({ account: 'RobinhoodMargin', investment: 'QQQ', activity: 'Buy', date: '2026-11-16', quantity, price, amount: quantity * price });

	test('현재가로 평가액과 수익을 낸다', () => {
		const p = getAccountInvestmentPerformance('RobinhoodMargin', 'QQQ', 700, [buy(30, 671.15)]);

		expect(p).toMatchObject({ price: 700, quantity: 30 });
		expect(p.marketValue).toBeCloseTo(21000);
		expect(p.periodReturn).toBeCloseTo(30 * (700 - 671.15));
	});

	// 2026-11-16 QQQ 첫 매수: 목록에 이름만 있고 가격이 없어 Holdings 가 NaN 이었다.
	test('가격이 없으면 평균 매입가로 평가한다', () => {
		const p = getAccountInvestmentPerformance('RobinhoodMargin', 'QQQ', undefined, [buy(30, 671.15)]);

		expect(p.price).toBeCloseTo(671.15);
		expect(p.marketValue).toBeCloseTo(20134.5);
		expect(p.periodReturn).toBeCloseTo(0);
	});
});

describe('getAccountPerformance', () => {
	test('가격 목록에 없는 종목도 죽지 않고 매입가로 평가한다', () => {
		const result = getAccountPerformance(
			'RobinhoodMargin',
			[{ name: 'QQQ', quantity: 30 }],
			[{ account: 'RobinhoodMargin', investment: 'QQQ', activity: 'Buy', date: '2026-11-16', quantity: 30, price: 671.15, amount: 20134.5 }],
			[{ name: 'TSLA', price: 384.1 }]
		);

		expect(result[0].marketValue).toBeCloseTo(20134.5);
	});
});
