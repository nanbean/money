import { EXPENSE_ACCOUNT_TYPES, flattenExpenseRows, accountTypeOf } from '../../utils/expense';
import { NON_EXPENSE_CATEGORY, NON_INCOME_CATEGORY } from '../../constants';

const useTransactions = (allAccountsTransactions, livingExpenseCardOnly, boAOnly) => {
	const inScope = (i) => {
		if (!EXPENSE_ACCOUNT_TYPES.includes(accountTypeOf(i))) return false;
		if (boAOnly && i.account !== 'BoA') return false;
		if (livingExpenseCardOnly && i.account !== '생활비카드') return false;
		return true;
	};

	const scoped = allAccountsTransactions.filter(inScope);
	const incomeTransactions = [];

	// 지출은 Spending / HomeCashFlow 와 같은 전처리를 쓴다. 분할 거래를 하위 항목으로
	// 펼치는 규칙이 화면마다 갈려서 같은 달 합계가 어긋난 적이 있다.
	//
	// '실제지출아님'·'실제수입아님' 은 돈이 오갔지만 소비·소득이 아닌 것이다(차량 매각,
	// 나중에 돌려받는 대납 등). 넣으면 Sankey 의 Savings 가 그만큼 틀린다 — 2026년
	// 차량 매각 $35,400 이 수입으로 잡혀 저축이 4,700만 원 부풀었다. Spending 화면과
	// 서버 주간 리포트도 이 둘을 뺀다.
	const expenseTransactions = flattenExpenseRows(scoped).filter(i => i.category !== NON_EXPENSE_CATEGORY);
	const isIncomeCategory = (category) => !category.startsWith('[') && category !== NON_INCOME_CATEGORY;

	scoped.forEach(i => {
		if (i.amount > 0 && isIncomeCategory(i.category) && !i.division) {
			incomeTransactions.push(i);
		}
		if (i.division) {
			i.division.forEach(item => {
				if (item.amount > 0 && isIncomeCategory(item.category)) {
					incomeTransactions.push({
						account: i.account,
						date: i.date,
						category: item.category,
						subcategory: item.subcategory,
						payee: item.description,
						amount: item.amount
					});
				}
			});
		}
	});

	return { incomeTransactions, expenseTransactions };
};

export default useTransactions;
