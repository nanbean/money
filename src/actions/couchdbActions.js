// import debounce from 'lodash.debounce';
import PouchDB from 'pouchdb';
import pouchdbFind from 'pouchdb-find';
import _ from 'lodash';
import debounce from 'lodash.debounce';
// uuid v3 의 'uuid/v1' 서브패스는 v7 부터 없어졌다. 이름 있는 내보내기로 바뀌었다.
// v11 을 쓴다 — v12+ 는 ESM 전용이고 server/ 가 CommonJS 라 require 할 수 없다.
import { v1 as uuidv1 } from 'uuid';
import moment from 'moment';

import {
	initCouchdbReportAction,
	finalizeCouchdbReportAction
} from './couchdbReportActions';

import {
	initCouchdbSettingAction,
	finalizeCouchdbSettingAction
} from './couchdbSettingActions';

import {
	accountsDB,
	initCouchdbAccountAction,
	finalizeCouchdbAccountAction
} from './couchdbAccountActions';

import { COUCHDB_URL } from '../constants';
import { applyMemoTags } from '../utils/memoTags';
import { isInvestmentCashName, invstAccountNameFor } from '../utils/investmentCash';
import { renameInTransaction } from '../utils/categoryRename';
import { renamePayeeDocs } from '../utils/payee';
import { isInternalTransferCategory } from '../utils/expense';

import {
	SET_ADD_TRANSACTION_FETCHING,
	SET_DELETE_TRANSACTION_FETCHING,
	SET_EDIT_TRANSACTION_FETCHING,
	SET_ALL_INVESTMENTS,
	SET_ALL_ACCOUNTS_TRANSACTIONS,
	ADD_ALL_ACCOUNTS_TRANSACTIONS,
	DELETE_ALL_ACCOUNTS_TRANSACTIONS,
	EDIT_ALL_ACCOUNTS_TRANSACTIONS,
	ADD_OR_EDIT_ALL_ACCOUNTS_TRANSACTIONS,
	RESET_ALL_ACCOUNTS_TRANSACTIONS,
	SET_HISTORY_LIST,
	SET_PAYEE_LIST,
	SET_WEEKLY_TRANSACTIONS,
	SET_TRANSACTIONS_FETCHING
} from './actionTypes';

PouchDB.plugin(pouchdbFind);

let transactionsDB = new PouchDB('transactions');
let stocksDB = new PouchDB('stocks');
let historiesDB = new PouchDB('histories');

let transactionsSync;
let stocksSync;
let historiesSync;
let currentUsername = null;

const updateAllInvestments = async (dispatch) => {
	dispatch(getAllInvestmentsList());
};

const updateAllInvestmentsDebounce = debounce(updateAllInvestments, 1000);

const normalizeTransaction = (doc) => ({
	...doc,
	type: doc.accountId ? doc.accountId.split(':')[1] : undefined,
	account: doc.accountId ? doc.accountId.split(':')[2] : undefined
});


// Locate the doubleEntry pair for an internal transfer transaction.
// Strict match: same date, opposite-sign amount, counterpart accountId, and
// reciprocal category. Returns null if zero or multiple candidates.
const findTransferPair = (t, allAccountsTransactions, accountList) => {
	if (!isInternalTransferCategory(t.category)) return null;

	// Preferred: explicit link by transferId. Unambiguous even when same-day
	// same-amount transfers collide. New docs always carry it; older docs
	// fall through to the legacy heuristic below.
	if (t.transferId) {
		const linked = (allAccountsTransactions || []).find(p =>
			p._id !== t._id && p.transferId === t.transferId
		);
		if (linked) return linked;
	}

	const counterName = t.category.replace(/^\[|\]$/g, '');
	const selfName = t.account || (t.accountId ? t.accountId.split(':')[2] : null);
	if (!counterName || !selfName) return null;
	const counterMeta = accountList.find(a => a.name === counterName);
	if (!counterMeta) return null;
	const counterAccountId = `account:${counterMeta.type}:${counterName}`;
	const expectedCategory = `[${selfName}]`;
	const tAmt = Number(t.amount) || 0;
	const tSign = Math.sign(tAmt);
	const tAbs = Math.abs(tAmt);
	const candidates = (allAccountsTransactions || []).filter(p => {
		const pAmt = Number(p.amount) || 0;
		return p._id !== t._id
			&& p.accountId === counterAccountId
			&& p.category === expectedCategory
			&& p.date === t.date
			&& Math.sign(pAmt) === -tSign
			&& Math.abs(pAmt) === tAbs;
	});
	return candidates.length === 1 ? candidates[0] : null;
};

// Drop NaN-valued numeric fields so they don't poison PouchDB docs.
const stripNaN = (obj) => {
	Object.keys(obj).forEach(k => {
		if (Number.isNaN(obj[k])) delete obj[k];
	});
	return obj;
};

// Build a doubleEntry counterpart doc for an internal-transfer source.
// Returns null when the counter account name in `[brackets]` doesn't resolve
// to a real account — caller should fall back to single-entry write.
const buildPairTransaction = (source, accountList) => {
	if (!isInternalTransferCategory(source.category)) return null;
	const counterName = source.category.replace(/^\[|\]$/g, '');
	const selfName = source.account || (source.accountId ? source.accountId.split(':')[2] : null);
	if (!counterName || !selfName) return null;
	const counterMeta = accountList.find(a => a.name === counterName);
	if (!counterMeta) return null;
	const pair = {
		...source,
		_id: `${source.date}:${counterName}:${uuidv1()}`,
		accountId: `account:${counterMeta.type}:${counterName}`,
		category: `[${selfName}]`,
		amount: -Number(source.amount)
	};
	delete pair._rev;
	delete pair.account;
	delete pair.type;
	return pair;
};

// Same-currency check between two accounts. Cross-currency transfers carry
// distinct amounts on each side (with embedded FX), so we never auto-sync them.
const isSameCurrencyPair = (selfAccountId, counterAccountId, accountList) => {
	const selfAcc = accountList.find(a => a._id === selfAccountId);
	const counterAcc = accountList.find(a => a._id === counterAccountId);
	if (!selfAcc || !counterAcc) return false;
	return (selfAcc.currency || 'KRW') === (counterAcc.currency || 'KRW');
};

// Stamp a transaction with denormalized currency + (when relevant) the
// at-write FX rate, so the doc is self-describing and historical FX is
// preserved. Mutates and returns the doc.
const stampMeta = (txn, accountList, fxRate, displayCurrency) => {
	const acc = accountList.find(a => a._id === txn.accountId);
	if (!acc) return txn;
	const txCur = acc.currency || 'KRW';
	txn.currency = txCur;
	if (txCur !== displayCurrency && Number.isFinite(fxRate) && fxRate > 0) {
		txn.fxRate = fxRate;
	} else {
		delete txn.fxRate; // same-currency: fxRate has no meaning
	}
	return txn;
};

const getAllTransactions = async () => {
	const transactionsResponse = await transactionsDB.allDocs({
		include_docs: true, // eslint-disable-line camelcase
		startkey: moment().subtract(30, 'years').format('YYYY-MM-DD'),
		endkey: `${moment().add(1, 'years').format('YYYY-MM-DD')}\ufff0`
	});
	const allTransactions = transactionsResponse.rows.map(i => i.doc).sort((a, b) => {
		if (a.date > b.date) {
			return 1;
		}
		if (a.date < b.date) {
			return -1;
		}
		return 0;
	});

	return allTransactions;
};

const STOCK_DOC_IDS = ['kospi', 'kosdaq', 'us'];

// 잔고 계산용. 문서 하나라도 없으면 던진다.
//
// 여기서 관용적으로 넘어가면 안 된다. getInvestmentList 는 종목을 못 찾으면 평가액을
// 매입가로 계산하고, updateAccount 가 그 값을 accountsDB 에 그대로 저장한다.
// 즉 일부 문서가 아직 복제되지 않은 순간에 호출되면 틀린 잔고가 영구히 기록된다.
const getAllInvestments = async () => {
	const docs = await Promise.all(STOCK_DOC_IDS.map(id => stocksDB.get(id)));

	return docs.flatMap(doc => doc.data || []);
};

// 표시용. 있는 문서만으로 목록을 만든다.
//
// 최초 로딩에는 로컬 PouchDB 가 비어 있어 get() 이 404 로 던졌고, 그 예외가 조용히
// 삼켜져서 Stock list 의 가격이 복제 완료까지(거래 28,000건 복제와 대역폭을 나눠 쓰며)
// 아무것도 뜨지 않았다. 재방문 시에는 지난 세션 데이터로 즉시 그리고, 복제가 끝나면
// 다시 디스패치되어 최신 값으로 바뀐다.
const readAvailableInvestments = async () => {
	const docs = await Promise.all(
		STOCK_DOC_IDS.map(id => stocksDB.get(id).catch(() => null))
	);

	return docs.filter(Boolean).flatMap(doc => doc.data || []);
};

const getAllHistories = async () => {
	const historiesResponse = await historiesDB.allDocs({ include_docs: true }); // eslint-disable-line camelcase
	const allHistories = historiesResponse.rows.map(i => i.doc);

	return allHistories;
};

const getInvestmentList = (allInvestments, allTransactions, transactions) => {
	const investments = [];
	for (let i = 0; i < transactions.length; i++) {
		const transaction = transactions[i];
		if (transaction) {
			const activity = transaction.activity;
			const investmentIdx = investments.findIndex((item) => item.name === transaction.investment);
			if (activity === 'Buy') {
				if (investmentIdx >= 0) {
					investments[investmentIdx].price = (investments[investmentIdx].price * investments[investmentIdx].quantity + transaction.price * transaction.quantity) / (investments[investmentIdx].quantity + transaction.quantity);
					investments[investmentIdx].quantity += transaction.quantity;
					investments[investmentIdx].gain -= transaction.commission ? transaction.commission : 0;
					investments[investmentIdx].amount += (transaction.amount);
				} else {
					investments.push({
						name: transaction.investment,
						quantity: transaction.quantity,
						price: transaction.price,
						amount: transaction.amount,
						gain: transaction.commission ? -transaction.commission : 0
					});
				}
			} else if (transaction.activity === 'Sell') {
				if (investmentIdx >= 0) {
					investments[investmentIdx].gain -= transaction.commission ? transaction.commission : 0;
					investments[investmentIdx].gain -= parseInt(investments[investmentIdx].price * investments[investmentIdx].quantity - transaction.price * transaction.quantity, 10);
					investments[investmentIdx].quantity -= transaction.quantity;
					investments[investmentIdx].amount -= transaction.amount;

					if (investments[investmentIdx].quantity === 0) {
						investments[investmentIdx].amount = 0;
					}
				}
			} else if (activity === 'ShrsIn') {
				try {
					const shrsOutTransactionFind = allTransactions.find(i => i.activity === 'ShrsOut' && i.investment === transaction.investment && i.date === transaction.date);
					const shrsOutTransactionPrice = shrsOutTransactionFind && shrsOutTransactionFind.price;

					if (investmentIdx >= 0) {
						investments[investmentIdx].price = (investments[investmentIdx].price * investments[investmentIdx].quantity + shrsOutTransactionPrice * transaction.quantity) / (investments[investmentIdx].quantity + transaction.quantity);
						investments[investmentIdx].quantity += transaction.quantity;
					} else {
						investments.push({
							name: transaction.investment,
							quantity: transaction.quantity,
							price: shrsOutTransactionPrice,
							amount: transaction.amount,
							gain: transaction.commission ? -transaction.commission : 0
						});
					}
				} catch (err) {
					console.log(err); // eslint-disable-line no-console
				}
			} else if (activity === 'ShrsOut') {
				if (investmentIdx >= 0) {
					investments[investmentIdx].quantity -= transaction.quantity;
					if (investments[investmentIdx].quantity === 0) {
						investments[investmentIdx].amount = 0;
					} else {
						investments[investmentIdx].amount -= (transaction.price * transaction.quantity);
					}
				}

			}
		}
	}

	return investments.map(i => {
		const investment = allInvestments.find(j => j.name === i.name);

		// 목록에는 있지만 시세를 아직 못 받은 종목(처음 산 종목)은 매입가로 평가한다.
		// 가격이 비면 평가액이 NaN 이 되어 계좌 잔액이 null 로 저장되고, 그 계좌와
		// 순자산 합계가 0 으로 보였다 (2026-11-16 QQQ 첫 매수). 다음 시세 갱신에 바뀐다.
		if (investment && Number.isFinite(investment.price)) {
			// update current price
			return {
				...i,
				purchasedPrice: i.price,
				purchasedValue: i.price * i.quantity,
				appraisedValue: investment.price * i.quantity,
				price: investment.price
			};
		} else {
			return {
				...i,
				purchasedPrice: i.price,
				purchasedValue: i.price * i.quantity,
				appraisedValue: i.price * i.quantity
			};
		}
	});
};

const getInvestmentBalance = (investments) => {
	let balance = 0;
	if (investments.length > 0) {
		balance = investments.map((i) => i.price * i.quantity).reduce((prev, curr) => prev + curr);
	}

	return balance;
};

const getBalance = (name, allTransactions, transactions) => {
	let balance = 0;
	for (let i = 0; i < transactions.length; i++) {
		const transaction = transactions[i];
		if (transaction) {
			balance += transaction.amount;
		}
	}

	// We have to subtract ivestment in investment cash account
	if (isInvestmentCashName(name)) {
		const accountId = `account:Invst:${name.split('_')[0]}`;
		const investmemtTransaction = allTransactions.filter(i => i.accountId === accountId);
		for (let i = 0; i < investmemtTransaction.length; i++) {
			const transaction = investmemtTransaction[i];
			if (transaction.activity === 'Buy' || transaction.activity === 'MiscExp') {
				balance -= transaction.amount;
			} else if (transaction.activity === 'Sell' || transaction.activity === 'Div') {
				balance += transaction.amount;
			}
		}
	}

	return balance;
};

const updateAccount = async (accountId) => {
	try {
		const allTransactions = await getAllTransactions();
		const allInvestments = await getAllInvestments();
		const account = await accountsDB.get(accountId);
		const type = accountId.split(':')[1];
		let balance = 0;
		let investments = [];

		if (type === 'Invst') {
			investments = getInvestmentList(allInvestments, allTransactions, allTransactions.filter(i => i.accountId === accountId));
			balance = getInvestmentBalance(investments);
			const cashBalance = getBalance(account.cashAccountId.split(':')[2], allTransactions, allTransactions.filter(i => i.accountId === account.cashAccountId));
			account.cashBalance = cashBalance;
			balance += cashBalance;
		} else {
			balance = getBalance(account.name, allTransactions, allTransactions.filter(i => i.accountId === accountId));
		}
		await accountsDB.put({ ...account, investments, balance });

		// 투자현금 계좌면 부모 Invst 계좌까지 갱신을 전파한다.
		const invstName = invstAccountNameFor(account.name);
		if (invstName) {
			await updateAccount(`account:Invst:${invstName}`);
		}
	} catch (err) {
		console.log(err); // eslint-disable-line no-console
	}
};

const startLiveTransactionsSync = (dispatch, remoteTransactionsDB) => {
	transactionsSync = transactionsDB.sync(remoteTransactionsDB, { live: true, retry: true })
		.on('change', function ({ change }) {
			for (let i = 0; i < change.docs.length; i++) {
				const doc = change.docs[i];
				if (doc._deleted) {
					dispatch({
						type: DELETE_ALL_ACCOUNTS_TRANSACTIONS,
						payload: doc._id
					});
				} else if (doc.accountId) {
					dispatch({
						type: ADD_OR_EDIT_ALL_ACCOUNTS_TRANSACTIONS,
						payload: normalizeTransaction(doc)
					});
				}
			}
		}).on('paused', function () {
			dispatch(setTranscationsFetchingAction(false));
		}).on('active', function () {
		}).on('denied', function () {
		}).on('error', function () {
		});
};

export const initCouchdbAction = username => {
	return async dispatch => {
		// destroy local DBs if switching to a different account (prevents cross-account data leak)
		if (currentUsername !== null && currentUsername !== username) {
			await transactionsDB.destroy();
			await historiesDB.destroy();
			transactionsDB = new PouchDB('transactions');
			historiesDB = new PouchDB('histories');
		}
		currentUsername = username;

		// Phase 1: bulk replication (batch_size 500 for fewer HTTP round trips)
		const remoteTransactionsDB = new PouchDB(`https://${COUCHDB_URL}/transactions_${username}`, { skip_setup: true }); // eslint-disable-line camelcase
		transactionsDB.replicate.from(remoteTransactionsDB, {
			batch_size: 500,
			batches_limit: 10
		}).on('complete', async function () {
			try {
				const result = await transactionsDB.allDocs({
					include_docs: true, // eslint-disable-line camelcase
					startkey: moment().subtract(30, 'years').format('YYYY-MM-DD'),
					endkey: `${moment().add(1, 'years').format('YYYY-MM-DD')}\ufff0`
				});
				const docs = result.rows.map(r => normalizeTransaction(r.doc)).sort((a, b) => {
					if (a.date > b.date) return 1;
					if (a.date < b.date) return -1;
					return 0;
				});
				dispatch({ type: RESET_ALL_ACCOUNTS_TRANSACTIONS, payload: docs });

				// Phase 2: live sync for incremental updates only
				startLiveTransactionsSync(dispatch, remoteTransactionsDB);
			} catch (e) {
				// allDocs failed — still clear the loading state
			} finally {
				dispatch(setTranscationsFetchingAction(false));
			}
		}).on('denied', function () {
			dispatch(setTranscationsFetchingAction(false));
		}).on('error', function () {
			dispatch(setTranscationsFetchingAction(false));
		});

		// stocks: bulk replication then live sync
		const remoteStocksDB = new PouchDB(`https://${COUCHDB_URL}/stocks`, { skip_setup: true }); // eslint-disable-line camelcase
		stocksDB.replicate.from(remoteStocksDB, {
			batch_size: 500,
			batches_limit: 2
		}).on('complete', function () {
			// 최초 복제 완료는 곧바로 반영한다. debounce 는 live sync 에서 연속으로
			// 들어오는 가격 변경을 묶기 위한 것인데, 여기에도 걸려 있어서 Stock list 가
			// 이유 없이 1초 더 비어 있었다.
			updateAllInvestmentsDebounce.cancel();
			updateAllInvestments(dispatch);
			// Phase 2: live sync for stock price updates
			stocksSync = stocksDB.sync(remoteStocksDB, { live: true, retry: true })
				.on('change', function () {
					updateAllInvestmentsDebounce(dispatch);
				}).on('denied', function () {
				}).on('error', function () {
				});
		}).on('denied', function () {
		}).on('error', function () {
		});

		// histories: one-shot replication only (no live sync needed)
		const remoteHistoriesDB = new PouchDB(`https://${COUCHDB_URL}/histories_${username}`, { skip_setup: true }); // eslint-disable-line camelcase
		historiesSync = historiesDB.replicate.from(remoteHistoriesDB, {
			batch_size: 500,
			batches_limit: 2
		}).on('complete', async function () {
			try {
				const result = await historiesDB.allDocs({ include_docs: true }); // eslint-disable-line camelcase
				const docs = result.rows.map(r => r.doc).filter(d => d && !d._id.startsWith('_'));
				dispatch({ type: SET_HISTORY_LIST, payload: docs });
			} catch (e) {
				// allDocs failed — history list remains empty
			}
		}).on('denied', function () {
		}).on('error', function () {
		});

		dispatch(initCouchdbReportAction(username));
		dispatch(initCouchdbSettingAction(username));
		dispatch(initCouchdbAccountAction(username));
	};
};

export const finalizeCouchdbAction = () => {
	return async dispatch => {
		transactionsSync && transactionsSync.cancel();
		stocksSync && stocksSync.cancel();
		historiesSync && historiesSync.cancel();
		currentUsername = null;
		// thunk 라 dispatch 해야 몸통이 돈다. 그냥 호출하면 함수만 만들어지고
		// reports·settings·accounts 의 live sync 가 취소되지 않는다.
		await dispatch(finalizeCouchdbReportAction());
		await dispatch(finalizeCouchdbSettingAction());
		await dispatch(finalizeCouchdbAccountAction());
	};
};

// 앱이 한참 뒤에 다시 열렸을 때 데이터를 다시 붙인다. iOS 홈 화면 PWA 는
// 새로 고침 수단이 없다 — utils/appResume.js 참고.
//
// 끊고 다시 붙이는 이유는 두 가지다. live sync 는 백그라운드에서 연결이
// 끊긴 뒤 되살아나지 않을 수 있고, histories·reports 는 애초에 일회성
// 복제라 처음 받은 뒤로는 절대 갱신되지 않는다.
//
// 초기화와 같은 경로를 쓴다. 복제는 체크포인트를 이어받으므로 바뀐 게 없으면
// 거의 공짜고, 콜드 스타트에서 이미 검증된 경로다.
export const resumeCouchdbAction = () => {
	return async dispatch => {
		// 로그인 전이면 할 일이 없다. initCouchdbAction 이 username 을 여기에
		// 남겨 두므로 Redux 를 거치지 않아도 된다.
		const username = currentUsername;
		if (!username) return;

		// 먼저 끊는다. 안 끊으면 복귀할 때마다 live sync 가 하나씩 쌓인다.
		await dispatch(finalizeCouchdbAction());
		await dispatch(initCouchdbAction(username));
	};
};

export const setAddTransactionFetchingAction = value => ({
	type: SET_ADD_TRANSACTION_FETCHING,
	payload: value
});

export const addTransactionAction = param => {
	return async (dispatch, getState) => {
		if (!param || !param.date || !param.account) return;
		const transaction = stripNaN({ ...param, _id: `${param.date}:${param.account}:${uuidv1()}` });
		delete transaction.account;
		delete transaction.type;
		applyMemoTags(transaction);

		const state = getState();
		const accountList = state.accountList || [];
		const settings = state.settings || {};
		const displayCurrency = settings.currency || 'KRW';
		const fxRate = Number(settings.exchangeRate);

		// Resolve doubleEntry pair before any dispatch / put so a missing
		// counter account or cross-currency mismatch can't leave the UI and
		// DB half-written.
		let pairTxn = null;
		if (isInternalTransferCategory(transaction.category)) {
			// Issue an explicit transferId so both halves are unambiguously
			// linked (replaces the legacy date+amount heuristic).
			transaction.transferId = uuidv1();
			const candidate = buildPairTransaction(transaction, accountList);
			if (candidate && isSameCurrencyPair(transaction.accountId, candidate.accountId, accountList)) {
				candidate.transferId = transaction.transferId;
				stampMeta(candidate, accountList, fxRate, displayCurrency);
				pairTxn = candidate;
			}
			// Counter account missing or cross-currency: skip auto-pair, the
			// transferId still stamps this side so a manually-added counterpart
			// can be linked later by editing it to the same transferId.
		}

		stampMeta(transaction, accountList, fxRate, displayCurrency);

		dispatch(setAddTransactionFetchingAction(true));
		dispatch({
			type: ADD_ALL_ACCOUNTS_TRANSACTIONS,
			payload: normalizeTransaction(transaction)
		});
		await transactionsDB.put(transaction);

		if (pairTxn) {
			dispatch({
				type: ADD_ALL_ACCOUNTS_TRANSACTIONS,
				payload: normalizeTransaction(pairTxn)
			});
			await transactionsDB.put(pairTxn);
			await updateAccount(pairTxn.accountId);
		}

		await updateAccount(transaction.accountId);
		dispatch(setAddTransactionFetchingAction(false));
	};
};

export const setEditTransactionFetchingAction = value => ({
	type: SET_EDIT_TRANSACTION_FETCHING,
	payload: value
});

export const editTransactionAction = param => {
	return async (dispatch, getState) => {
		if (!param) return;
		const transaction = stripNaN({ ...param, ...param.changed });
		const accountId = `account:${transaction.type}:${transaction.account}`;
		const original = param;
		delete transaction.changed;
		delete transaction.account;
		delete transaction.type;
		// Keep the embedded accountId in lockstep with the (possibly edited)
		// type/account so stampMeta reads the right currency.
		transaction.accountId = accountId;
		applyMemoTags(transaction);

		const state = getState();
		const accountList = state.accountList || [];
		const allAccountsTransactions = state.allAccountsTransactions || [];
		const settings = state.settings || {};
		const displayCurrency = settings.currency || 'KRW';
		const fxRate = Number(settings.exchangeRate);

		const wasTransfer = isInternalTransferCategory(original.category);
		const isStillTransfer = isInternalTransferCategory(transaction.category);
		const oldPair = wasTransfer ? findTransferPair(original, allAccountsTransactions, accountList) : null;
		// Category retarget — e.g. [A] → [B]. Old pair lives on the wrong
		// counter account; we must drop it and create a fresh pair.
		const counterChanged = wasTransfer && isStillTransfer
			&& original.category !== transaction.category;

		// Decide the transferId for the post-edit doc.
		//   - still a transfer & same counter → reuse existing id (or mint one
		//     for legacy docs so this edit propagates the link).
		//   - transitioning into a transfer or counter changed → fresh id.
		//   - no longer a transfer → drop the field.
		if (isStillTransfer) {
			if (wasTransfer && !counterChanged) {
				transaction.transferId = original.transferId || oldPair?.transferId || uuidv1();
			} else {
				transaction.transferId = uuidv1();
			}
		} else {
			delete transaction.transferId;
		}

		stampMeta(transaction, accountList, fxRate, displayCurrency);

		dispatch(setEditTransactionFetchingAction(true));
		dispatch({
			type: EDIT_ALL_ACCOUNTS_TRANSACTIONS,
			payload: transaction
		});
		await transactionsDB.put({ ...transaction });
		await updateAccount(accountId);

		try {
			// Case 1: transfer → non-transfer. Drop the orphaned counterpart.
			if (wasTransfer && !isStillTransfer) {
				if (oldPair) {
					const liveDoc = await transactionsDB.get(oldPair._id).catch(() => null);
					if (liveDoc) {
						await transactionsDB.remove(liveDoc);
						dispatch({ type: DELETE_ALL_ACCOUNTS_TRANSACTIONS, payload: oldPair._id });
						await updateAccount(oldPair.accountId);
					}
				}
				return;
			}

			// Case 2 & 3: pair must be (re)created — either a brand new transfer,
			// or the counter account just changed.
			if (isStillTransfer && (!wasTransfer || counterChanged)) {
				if (counterChanged && oldPair) {
					const liveDoc = await transactionsDB.get(oldPair._id).catch(() => null);
					if (liveDoc) {
						await transactionsDB.remove(liveDoc);
						dispatch({ type: DELETE_ALL_ACCOUNTS_TRANSACTIONS, payload: oldPair._id });
						await updateAccount(oldPair.accountId);
					}
				}
				const candidate = buildPairTransaction(transaction, accountList);
				if (candidate && isSameCurrencyPair(transaction.accountId, candidate.accountId, accountList)) {
					candidate.transferId = transaction.transferId;
					stampMeta(candidate, accountList, fxRate, displayCurrency);
					dispatch({
						type: ADD_ALL_ACCOUNTS_TRANSACTIONS,
						payload: normalizeTransaction(candidate)
					});
					await transactionsDB.put(candidate);
					await updateAccount(candidate.accountId);
				}
				// Cross-currency or unresolved counter account: skip auto-pair,
				// user manages the other side manually.
				return;
			}

			// Case 4: same transfer (same counter account) — sync amount /
			// date / payee / memo / subcategory across the pair.
			if (wasTransfer && isStillTransfer && oldPair) {
				if (!isSameCurrencyPair(transaction.accountId, oldPair.accountId, accountList)) {
					return; // cross-currency: leave pair as-is so FX isn't overwritten
				}

				const liveDoc = await transactionsDB.get(oldPair._id);
				const newAmount = -Number(transaction.amount);
				const dateChanged = transaction.date !== oldPair.date;
				// Only sync subcategory when the edit explicitly carried one;
				// undefined would silently strip the field on JSON serialize.
				const syncedSubcategory = transaction.subcategory !== undefined
					? transaction.subcategory
					: liveDoc.subcategory;

				if (dateChanged) {
					// _id encodes the date, so a date change means remove + new put
					await transactionsDB.remove(liveDoc);
					dispatch({ type: DELETE_ALL_ACCOUNTS_TRANSACTIONS, payload: oldPair._id });
					const counterName = oldPair.accountId.split(':')[2];
					const newDoc = {
						...liveDoc,
						_id: `${transaction.date}:${counterName}:${uuidv1()}`,
						date: transaction.date,
						amount: newAmount,
						payee: transaction.payee,
						memo: transaction.memo,
						subcategory: syncedSubcategory,
						transferId: transaction.transferId
					};
					delete newDoc._rev;
					stampMeta(newDoc, accountList, fxRate, displayCurrency);
					const result = await transactionsDB.put(newDoc);
					dispatch({
						type: ADD_OR_EDIT_ALL_ACCOUNTS_TRANSACTIONS,
						payload: normalizeTransaction({ ...newDoc, _rev: result.rev })
					});
				} else {
					const updated = {
						...liveDoc,
						amount: newAmount,
						payee: transaction.payee,
						memo: transaction.memo,
						subcategory: syncedSubcategory,
						transferId: transaction.transferId
					};
					stampMeta(updated, accountList, fxRate, displayCurrency);
					const result = await transactionsDB.put(updated);
					dispatch({
						type: EDIT_ALL_ACCOUNTS_TRANSACTIONS,
						payload: normalizeTransaction({ ...updated, _rev: result.rev })
					});
				}
				await updateAccount(oldPair.accountId);
			}
		} catch (err) {
			console.log('editTransactionAction pair sync error:', err); // eslint-disable-line no-console
		}
	};
};

export const setDeleteTransactionFetchingAction = value => ({
	type: SET_DELETE_TRANSACTION_FETCHING,
	payload: value
});

export const deleteTransactionAction = params => {
	return async (dispatch, getState) => {
		if (!params) return;
		dispatch(setDeleteTransactionFetchingAction(true));

		const state = getState();
		const accountList = state.accountList || [];
		const allAccountsTransactions = state.allAccountsTransactions || [];

		// Locate the doubleEntry pair before we delete the original record,
		// so we can remove both halves of the transfer atomically (otherwise
		// the counterpart becomes an orphan booking).
		const pair = isInternalTransferCategory(params.category)
			? findTransferPair(params, allAccountsTransactions, accountList)
			: null;

		dispatch({
			type: DELETE_ALL_ACCOUNTS_TRANSACTIONS,
			payload: params._id
		});
		await transactionsDB.remove(params._id, params._rev);
		await updateAccount(params.accountId);

		if (pair) {
			try {
				const liveDoc = await transactionsDB.get(pair._id);
				await transactionsDB.remove(liveDoc);
				dispatch({ type: DELETE_ALL_ACCOUNTS_TRANSACTIONS, payload: pair._id });
				await updateAccount(pair.accountId);
			} catch (err) {
				console.log('deleteTransactionAction pair removal error:', err); // eslint-disable-line no-console
			}
		}
	};
};

// 거래 _id 는 'YYYY-MM-DD:계좌명:uuid' 라서 날짜 prefix 로 범위를 좁힐 수 있다.
// CouchDB 에서 _id 는 공짜로 인덱싱되는 유일한 필드라 이 자체는 정당하다.
//
// 다만 _id 는 불변인데 거래 날짜는 편집 가능하다. 그래서 이미 132건(0.5%)의
// _id 날짜가 date 필드와 어긋나 있다 — 최대 90일, 최근 건은 ±1~2일.
//
// 소비하는 두 리듀서(weeklyTransactions, latestTransactions)가 date 필드로 다시
// 거르므로 넓게 적재하는 것은 무해하다. 위험은 반대쪽이다 — date 는 범위 안인데
// _id 가 밖이면 리듀서가 볼 기회조차 없이 누락된다. 주 경계에 ±1~2일 어긋난
// 거래가 정확히 이 경우다. 그래서 양쪽으로 여유를 둔다.
//
// 이 조회는 전체 적재(SET_ALL_ACCOUNTS_TRANSACTIONS)가 도착하기 전에 홈을 빨리
// 그리기 위한 빠른 경로다. 전체 적재가 오면 같은 리듀서가 상태를 교정하므로,
// 여유분은 그 사이 구간만 덮으면 된다. 관측된 최대 어긋남(90일)을 감싼다.
const ID_DATE_DRIFT_MARGIN_DAYS = 100;

const getWeeklyTransactions = async () => {
	const transactionsResponse = await transactionsDB.allDocs({
		include_docs: true, // eslint-disable-line camelcase
		startkey: moment().subtract(1, 'weeks').subtract(ID_DATE_DRIFT_MARGIN_DAYS, 'days').format('YYYY-MM-DD'),
		endkey: `${moment().add(ID_DATE_DRIFT_MARGIN_DAYS, 'days').format('YYYY-MM-DD')}\ufff0`
	});
	const allTransactions = transactionsResponse.rows.map(i => i.doc).filter(Boolean);

	return allTransactions;
};

export const getWeeklyTransactionsAction = () => {
	return async dispatch => {
		const allTransactions = await getWeeklyTransactions();

		dispatch({
			type: SET_WEEKLY_TRANSACTIONS,
			payload: allTransactions.map(normalizeTransaction)
		});
	};
};

const getAllAccountsTransactions = () => {
	return async dispatch => {
		const allTransactions = await getAllTransactions();

		dispatch({
			type: SET_ALL_ACCOUNTS_TRANSACTIONS,
			payload: allTransactions.map(normalizeTransaction)
		});
	};
};

export const getAllAccountsTransactionsAction = () => {
	return async dispatch => {
		dispatch(getAllAccountsTransactions());
	};
};

const getAllInvestmentsList = () => {
	return async dispatch => {
		const allInvestments = await readAvailableInvestments();

		dispatch({
			type: SET_ALL_INVESTMENTS,
			payload: allInvestments
		});
	};
};

export const getAllInvestmentsListAction = () => {
	return async dispatch => {
		dispatch(getAllInvestmentsList());
	};
};

const getHistoryList = () => {
	return async dispatch => {
		const historyList = await getAllHistories();

		dispatch({
			type: SET_HISTORY_LIST,
			payload: historyList
		});
	};
};

export const getHistoryListAction = () => {
	return async dispatch => {
		dispatch(getHistoryList());
	};
};

export const getPayeeListAction = () => {
	return async dispatch => {
		const allTransactions = await getAllTransactions();
		const payees = allTransactions.map(i => i.payee).filter(i => i);

		dispatch({
			type: SET_PAYEE_LIST,
			payload: _.uniq(payees.sort())
		});
	};
};

// 카테고리 이름 변경을 거래에도 반영한다.
//
// 예전에는 목록의 문자열만 바꿨다. 거래는 category/subcategory 두 필드로 이름을
// 들고 있고 분할 항목도 같으므로, 옮기지 않으면 거래가 목록에 없는 이름에 남는다.
// 리포트는 거래에서 카테고리를 뽑기 때문에 옛 이름과 새 이름이 나란히 뜬다 —
// 이름 변경이 아니라 이력 분기다.
//
// '식비:군것질' 처럼 4,000건 넘게 걸린 이름도 있어서 bulkDocs 로 한 번에 쓴다.
// 바뀐 문서만 골라 보낸다.
export const renameCategoryInTransactionsAction = (oldName, newName) => {
	return async dispatch => {
		const allTransactions = await getAllTransactions();
		const changed = allTransactions
			.map(transaction => renameInTransaction(transaction, oldName, newName))
			.filter(Boolean);

		if (changed.length === 0) return 0;

		const results = await transactionsDB.bulkDocs(changed);
		const failed = results.filter(r => r && r.error);
		if (failed.length > 0) {
			console.log(`renameCategoryInTransactions: ${failed.length} failed`, failed[0]); // eslint-disable-line no-console
		}

		dispatch(getAllAccountsTransactionsAction());
		return changed.length - failed.length;
	};
};

// 가맹점 이름 일괄 변경. 거래 하나의 이름을 고칠 때 같은 가맹점(대소문자·공백 무시)의
// 다른 거래도 함께 바꾼다 — Amex 가 로마자로 보낸 한국 상호('DEOJEIMAKES JUSIKHOESA')를
// 한 번에 '더제이메이크스' 로 정리하려는 것. 원래 표기는 originalPayee 에 남아 서버가 다음
// 알림부터 이 이름을 쓴다. 이름만 바꾸므로 editTransactionAction(이체 짝 처리 등)을
// 거치지 않고 bulkDocs 로 한 번에 쓴다. excludeId 는 따로 저장되는 편집 중인 거래.
export const renamePayeeInTransactionsAction = (oldPayee, newPayee, excludeId) => {
	return async dispatch => {
		const allTransactions = await getAllTransactions();
		const changed = renamePayeeDocs(allTransactions, oldPayee, newPayee, excludeId);
		if (changed.length === 0) return 0;

		const results = await transactionsDB.bulkDocs(changed);
		const failed = results.filter(r => r && r.error);
		if (failed.length > 0) {
			console.log(`renamePayeeInTransactions: ${failed.length} failed`, failed[0]); // eslint-disable-line no-console
		}

		dispatch(getAllAccountsTransactionsAction());
		return changed.length - failed.length;
	};
};

export const setTranscationsFetchingAction = value => ({
	type: SET_TRANSACTIONS_FETCHING,
	payload: value
});
