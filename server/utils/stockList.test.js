const { mergeStockList } = require('./stockList');

describe('mergeStockList', () => {
	const existing = [{
		name: 'TSLA',
		googleSymbol: 'NASDAQ:TSLA',
		currency: 'USD',
		price: 384.3,
		rate: -1.52,
		prevClose: 390.22,
		prevCloseDate: '2026-11-16',
		weeklyPrices: [{ date: '2026-11-16', price: 384.3 }]
	}];

	// 예전에는 price·rate 만 남아 주간 차트와 전일 종가가 매달 지워졌다.
	test('기존 종목의 시세 필드를 모두 남긴다', () => {
		const [tsla] = mergeStockList([{ name: 'TSLA', googleSymbol: 'NASDAQ:TSLA', currency: 'USD' }], existing);

		expect(tsla).toMatchObject({
			price: 384.3,
			rate: -1.52,
			prevClose: 390.22,
			prevCloseDate: '2026-11-16',
			weeklyPrices: [{ date: '2026-11-16', price: 384.3 }]
		});
	});

	test('마스터가 주는 값은 새 값으로 바꾼다', () => {
		const [tsla] = mergeStockList([{ name: 'Tesla', googleSymbol: 'NASDAQ:TSLA', currency: 'USD' }], existing);

		expect(tsla.name).toBe('Tesla');
	});

	test('새 종목은 그대로, 마스터에서 빠진 종목은 버린다', () => {
		const result = mergeStockList([{ name: 'ANT', googleSymbol: 'NASDAQ:ANT', currency: 'USD' }], existing);

		expect(result).toEqual([{ name: 'ANT', googleSymbol: 'NASDAQ:ANT', currency: 'USD' }]);
	});
});
