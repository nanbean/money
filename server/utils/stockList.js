// 종목 마스터로 목록을 다시 만들 때 기존 시세 필드를 남긴다.
//
// 예전에는 price·rate 만 옮겨서 prevClose·prevCloseDate·weeklyPrices 가 매달 지워졌다.
// 홈 Stock list 의 주간 차트가 비고, 등락률 계산용 전일 종가 캐시도 사라졌다
// (2026-11-30 수동 갱신에서 확인). 마스터가 주는 값(name·googleSymbol·currency 등)은
// 새 값으로 덮고, 나머지 시세 필드는 기존 것을 그대로 둔다.
const mergeStockList = (newStocks, existingData) => {
	const existingMap = new Map();
	(existingData || []).forEach(item => {
		if (item && item.googleSymbol) existingMap.set(item.googleSymbol, item);
	});

	return (newStocks || []).map(stock => {
		const existing = existingMap.get(stock.googleSymbol);
		return existing ? { ...existing, ...stock } : stock;
	});
};

module.exports = { mergeStockList };
