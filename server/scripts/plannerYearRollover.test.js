const { sameSheetBRows, normalBRows, colLetter } = require('./plannerYearRollover');

describe('plannerYearRollover 참조 판정', () => {
	describe('sameSheetBRows — Normal 안에서 B열(첫해)을 가리키는가', () => {
		test.each([
			['이전 열 참조', '=B2+B2*$A$90', [2, 2]],
			['절대 참조', '=-$B$67*$A100', [67]],
			['범위 양끝', '=SUM(B77:B82)', [77, 82]],
			['행 고정', '=C2/((1+$A$88)^(C$1-B$1))', [1]]
		])('%s 는 잡는다', (_label, formula, rows) => {
			expect(sameSheetBRows(formula)).toEqual(rows);
		});

		test.each([
			// 2026-12-31 dry-run 에서 실제로 오탐했던 형태. 범위 끝 $B$33 은 다른 시트의 B열이다.
			['다른 시트 범위', '=VLOOKUP(AD34/0.0016,\'기타 데이터\'!$A$3:$B$33,2)'],
			['다른 시트 단일 셀', '=수익률계산!B5*2'],
			['다른 열 (AB)', '=IF(C1>=$AB$1,0,1)'],
			['함수 이름 안의 B', '=SUBTOTAL(9,C2:C5)+ABS(C3)'],
			['첫 연도 참조', '=C2/((1+$A$88)^(C$1-INDEX($1:$1,2)))'],
			['문자열 안의 B', '=IF(C2>0,"B2","")']
		])('%s 는 잡지 않는다', (_label, formula) => {
			expect(sameSheetBRows(formula)).toEqual([]);
		});
	});

	describe('normalBRows — 다른 시트에서 Normal!B 를 가리키는가', () => {
		test.each([
			['=Normal!B70', [70]],
			['=\'Normal\'!$B$4', [4]],
			['=Normal!C4', []],
			['=Normal!AB4', []]
		])('%s → %j', (formula, rows) => {
			expect(normalBRows(formula)).toEqual(rows);
		});
	});

	test('colLetter 는 0-based 열 번호를 A1 표기로 바꾼다', () => {
		expect([0, 1, 25, 26, 47].map(colLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AV']);
	});
});
