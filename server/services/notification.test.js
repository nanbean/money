const notification = require('./notification');
const { addTransaction, getHistory } = notification;
const messaging = require('./messaging');
const moment = require('moment-timezone');
const settingService = require('./settingService');
const transactionService = require('./transactionService');
const notificationService = require('./notificationService');

// Mock dependencies
jest.mock('./settingService', () => ({
	getCategoryList: jest.fn(),
	getExchangeRate: jest.fn()
}));
jest.mock('./transactionService', () => ({
	getAllTransactions: jest.fn(),
	addTransaction: jest.fn(),
	updateTransactions: jest.fn()
}));
jest.mock('./notificationService', () => ({
	addNotification: jest.fn(),
	listNotifications: jest.fn()
}));

jest.mock('./messaging', () => ({
	sendNotification: jest.fn()
}));

// Mock Google Generative AI
const mockSendMessage = jest.fn();
const mockStartChat = jest.fn(() => ({
	sendMessage: mockSendMessage
}));
const mockGetGenerativeModel = jest.fn(() => ({
	startChat: mockStartChat
}));
jest.mock('@google/generative-ai', () => ({
	GoogleGenerativeAI: jest.fn(() => ({
		// 호출 시점에 mockGetGenerativeModel를 참조하도록 함수로 감싸줍니다.
		getGenerativeModel: (...args) => mockGetGenerativeModel(...args)
	})),
	HarmCategory: {},
	HarmBlockThreshold: {}
}));

describe('notification service', () => {
	// 각 테스트 전에 모든 mock을 초기화합니다.
	beforeEach(() => {
		jest.clearAllMocks();
		// 중복 확인 로직의 시간 제어를 위해 fake timer를 사용합니다.
		jest.useFakeTimers();
		if (notification.reset) {
			notification.reset();
		}
		jest.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	describe('getHistory', () => {
		it('should call notificationService.listNotifications and return the result', async () => {
			// Arrange
			const mockHistory = [
				'text: \'notification1\'',
				'title: \'T2\', text: \'notification2\''
			];
			notificationService.listNotifications.mockResolvedValue(mockHistory);
			const size = 2;

			// Act
			const result = await getHistory(size);

			// Assert
			expect(notificationService.listNotifications).toHaveBeenCalledWith(size);
			expect(result).toEqual(mockHistory);
		});
	});

	describe('addTransaction', () => {
		beforeEach(() => {
			// addTransaction 테스트를 위한 공통 mock 설정
			transactionService.getAllTransactions.mockResolvedValue([]);
			settingService.getCategoryList.mockResolvedValue(['식비', '교통비', '생활용품']);
			mockSendMessage.mockResolvedValue({ response: { text: () => '식비' } });
		});

		it('should return false for duplicated transactions within 10 seconds', async () => {
			// Arrange
			const body = {
				packageName: 'com.usbank.mobilebanking',
				text: 'PURCHASE SKYPASS Visa Signature® Card 2901 BAB Great Mall $44.84.'
			};
			
			// Act
			// 첫 번째 호출로 마지막 거래 내역을 기록
			const firstCallResult = await addTransaction(body); 
			// 5초 후 다시 호출
			jest.advanceTimersByTime(5000); 
			const secondCallResult = await addTransaction(body);

			// Assert
			expect(firstCallResult).toBe(true);
			expect(secondCallResult).toBe(false);
			// DB에는 한 번만 추가되어야 함
			expect(transactionService.addTransaction).toHaveBeenCalledTimes(1);
		});

		it('should process transaction if it is not a duplicate (time elapsed)', async () => {
			// Arrange
			const body = {
				packageName: 'com.usbank.mobilebanking',
				text: 'PURCHASE SKYPASS Visa Signature® Card 2901 Wow Mall $44.84.'
			};
			
			// Act
			await addTransaction(body);
			// 11초 후 다시 호출
			jest.advanceTimersByTime(11000); 
			await addTransaction(body);

			// Assert
			expect(transactionService.addTransaction).toHaveBeenCalledTimes(2);
		});

		it('should return false if body is incomplete', async () => {
			expect(await addTransaction({})).toBe(false);
			expect(await addTransaction({ packageName: 'test' })).toBe(false);
			expect(await addTransaction({ text: 'test' })).toBe(false);
		});

		it('should do nothing for cancellation messages', async () => {
			// Arrange
			// 실제 취소 알림에는 금액이 있다. 금액이 없으면 거래일 수 없어
			// 조용히 버려지므로(no-amount) 알림 여부를 볼 수 없다.
			const body = {
				packageName: 'com.kbcard.kbkookmincard',
				text: 'KB국민카드1*8*승인취소\n김*심\n9,100원 일시불\n10/30 19:16\n메가엠지씨커피'
			};

			// Act
			const result = await addTransaction(body);

			// Assert
			expect(transactionService.addTransaction).not.toHaveBeenCalled();
			// 파싱 실패로 간주하여 실패 알림 전송
			expect(messaging.sendNotification).toHaveBeenCalledWith('⚠️ Transaction', 'Failed to parse transaction', 'receipt');
			expect(result).toBe(false);
		});

		describe('Transaction Parsing', () => {
			it('should correctly parse an American Express (com.americanexpress.android.acctsvcs.us) notification', async () => {
				// Arrange
				const body = {
					packageName: 'com.americanexpress.android.acctsvcs.us',
					text: 'American Express: A charge of $25.50 was just approved on your Card ending in 12345 at STARBUCKS.'
				};
				const expectedDate = moment().tz('Asia/Seoul').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					amount: -25.50,
					payee: 'STARBUCKS',
					accountId: 'account:Bank:BoA'
				});
			});

			// 한국 오전 결제는 미국 서부 날짜로 아직 전날이다. 서울 날짜로 기록해야 한다.
			it('Amex 는 서울 날짜로 기록한다 (한국 11/01 오전 = 미국 서부 10/31 오후)', async () => {
				// Arrange
				jest.setSystemTime(new Date('2026-11-01T09:30:00+09:00'));

				// Act
				await addTransaction({
					packageName: 'ios.Amex',
					title: 'Amex',
					text: 'You have a $12.34 charge on your American Express Card ending in 91000 at CU DONGTAN.'
				});

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					date: '2026-11-01',
					amount: -12.34,
					payee: 'CU DONGTAN'
				});
			});

			// iOS 알림은 packageName 이 'ios.Amex' 로 온다. 안드로이드 패키지명만
			// 보던 시절에는 no-parser 로 떨어져 거래를 잃었다. 실측 본문이다.
			it('should correctly parse an iOS Amex (ios.Amex) notification', async () => {
				// Arrange
				const body = {
					packageName: 'ios.Amex',
					title: 'Amex',
					text: '\nYou have a $209.64 charge on your American Express Card ending in 91000 at HILTON GYEONGJU.'
				};
				const expectedDate = moment().tz('Asia/Seoul').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					amount: -209.64,
					payee: 'HILTON GYEONGJU',
					accountId: 'account:Bank:BoA'
				});
			});

			// 폰 자동화가 'packagaName' 으로 보내는 알림이 있다. 가드에 걸려
			// 본문이 통째로 버려졌다.
			it('should accept the misspelled packagaName field', async () => {
				// Arrange
				const body = {
					packagaName: 'ios.Amex',
					title: 'Amex',
					text: '\nYou have a $209.64 charge on your American Express Card ending in 91000 at HILTON GYEONGJU.'
				};

				// Act
				const result = await addTransaction(body);

				// Assert
				expect(result).toBe(true);
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					amount: -209.64,
					payee: 'HILTON GYEONGJU'
				});
			});

			// 신한 신용카드 승인 문자. 체크카드와 형식이 달라 파서가 없었다.
			it('should correctly parse a Shinhan credit card (신한카드) SMS', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					title: '1544-7200',
					text: '[Web발신]\n신한카드(5487)승인 김*심 17,500원(일시불)09/20 15:00 키다리식품 ( 누적41,290원'
				};
				const expectedDate = moment('09/20', 'MM/DD').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					// 문장 끝 '누적41,290원' 이 아니라 승인 금액을 써야 한다.
					amount: -17500,
					payee: '키다리식품',
					accountId: 'account:Bank:급여계좌'
				});
			});

			// 누적액 앞 여는 괄호가 없는 형식도 온다. 괄호를 필수로 보던 동안
			// '화성시청 누적47,790원' 이 상호로 기록됐다.
			it('should strip the running total when it has no parenthesis', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					text: '[Web발신]\n신한카드(5487)승인 김*심 2,000원(일시불)09/21 11:33 화성시청 누적47,790원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					amount: -2000,
					payee: '화성시청'
				});
			});

			it('should keep parentheses that belong to the merchant name', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					text: '[Web발신]\n신한카드(5487)승인 김*심 32,000원(일시불)09/21 19:04 （유）아웃백 동탄점 ( 누적79,790원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					amount: -32000,
					payee: '（유）아웃백 동탄점'
				});
			});

			it('should parse a Shinhan credit card SMS paid in installments', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					text: '[Web발신]\n신한카드(5487)승인 김*심 360,000원(할부3개월)09/20 11:02 이케아광명점 ( 누적401,290원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					amount: -360000,
					payee: '이케아광명점'
				});
			});

			it('should correctly parse a Samsung Check Card (삼성체크) notification', async () => {
				// Arrange
				const body = {
					packageName: 'some.app',
					text: '[삼성체크]승인\n이*정\n5,000원\n12/26 08:00\n파리바게뜨'
				};
				const expectedDate = moment('12/26', 'MM/DD').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					amount: -5000,
					payee: '파리바게뜨',
					accountId: 'account:CCard:생활비카드'
				});
			});
			
			// KB국민카드는 같은 내용이 두 형식으로 온다. 줄바꿈만 공백으로 바꾸면
			// 동일해진다 — 실측 266건에서 두 형식 모두 파싱된다.
			it('should parse a KB card notification in the newline format', async () => {
				// Arrange
				const body = {
					packageName: 'com.kbcard.kbkookmincard',
					text: 'KB국민카드1*8*승인\n김*심님\n14,160원 일시불\n09/02 16:13\n11번가\n누적120,830원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					date: moment('09/02', 'MM/DD').format('YYYY-MM-DD'),
					amount: -14160,
					payee: '11번가',
					accountId: 'account:CCard:KB카드'
				});
			});

			// 모델 이름은 config 한 곳에서 와야 한다.
			//
			// 2026-09-08: 새 키로 바꾸자 gemini-2.5-flash 가 404('no longer
			// available to new users')를 냈다. 이름이 세 곳에 하드코딩돼 있어
			// 한 곳만 고치면 나머지가 조용히 깨진다. 그리고 이 경로는 에러를
			// 삼키고 '분류없음' 을 쓰므로 깨진 게 로그에만 남는다.
			it('config 의 모델 이름을 쓴다', async () => {
				// Act
				await addTransaction({
					packageName: 'com.usbank.mobilebanking',
					text: 'PURCHASE SKYPASS Visa Signature® Card 2901 NEW MERCHANT $1.00.'
				});

				// Assert
				expect(mockGetGenerativeModel).toHaveBeenCalledWith(
					expect.objectContaining({ model: require('../config').geminiModel })
				);
			});

			// 필드가 어긋난 요청도 로그로 보여야 한다. 그러지 않으면 "요청이
			// 안 왔다" 와 "형식이 다르다" 가 로그에서 똑같이 아무것도 아니다.
			describe('형식이 어긋난 요청', () => {
				test.each([
					['text 없음', { packageName: 'ios.NHPay' }],
					['필드 이름 다름', { packageName: 'ios.NHPay', message: 'NH카드6*4*승인' }],
					['packageName 없음', { text: 'NH카드6*4*승인' }],
					['빈 본문', { packageName: 'ios.NHPay', text: '' }],
					['빈 객체', {}]
				])('%s 을 거부하고 로그를 남긴다', async (_label, body) => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					const result = await addTransaction(body);

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(log.mock.calls.some(([first]) => String(first).includes('[notify] rejected')))
						.toBe(true);

					log.mockRestore();
				});
			});

			// 회귀 방지. 예전에는 ios.* 만 남겨서, 안드로이드·SMS 알림은 거래가
			// 기록돼도 어느 앱이 보냈는지 로그에서 알 수 없었다.
			describe('알림 로그', () => {
				const capture = async (body) => {
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});
					await addTransaction(body);
					const lines = log.mock.calls.map((c) => c.map(String).join(' '));
					log.mockRestore();
					return lines;
				};

				test.each([
					['안드로이드 KB', {
						packageName: 'com.kbcard.kbkookmincard',
						text: 'KB국민카드\n승인\n14,160원\n09/02\n11번가'
					}],
					['SMS (packageName 이 메시지앱)', {
						packageName: 'com.google.android.apps.messaging',
						text: '[Web발신]\nNH카드6*4*승인\n김*심\n52,000원\n08/28 14:16\n최선도'
					}],
					['iOS NH Pay', {
						packageName: 'ios.NHPay',
						text: 'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도'
					}]
				])('%s 의 packageName 을 남긴다', async (_label, body) => {
					// Act
					const lines = await capture(body);

					// Assert
					const received = lines.find((l) => l.includes('[notify] received'));
					expect(received).toBeDefined();
					expect(received).toContain(body.packageName);
				});

				// 어느 파서가 잡았는지 알아야 잘못 잡힌 경우를 추적할 수 있다.
				it('기록 시 파서 인덱스를 남긴다', async () => {
					// Act
					const lines = await capture({
						packageName: 'ios.NHPay',
						text: 'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도'
					});

					// Assert
					const recorded = lines.find((l) => l.includes('[notify] recorded'));
					expect(recorded).toContain('"parserIndex"');
					expect(recorded).toContain('"payee":"최선도"');
				});

				it('파서가 없으면 no-parser 를 남긴다', async () => {
					// Act
					const lines = await capture({ packageName: 'com.unknown.app', text: '알 수 없는 알림 12,000원' });

					// Assert
					expect(lines.some((l) => l.includes('[notify] no-parser'))).toBe(true);
				});
			});

			// 광고는 거래도 만들지 않고 ⚠️ 푸시도 보내지 않는다. 예전에는 롯데
			// 파서(#4)까지 흘러가서 파싱 실패 알림이 떴다.
			describe('광고 알림', () => {
				// 2026-09-03 실측 원문 두 건.
				const ADS = [
					['룰렛 광고', 'ios.lottecard', '(광고)100% 당첨되는 행운 룰렛 돌려요\n최대 1만 띵코인 획득 찬스\r\n\r\n※ 수신거부: 전체메뉴-내 카드 정보-알림 설정'],
					// 본문에 '65,365원' 이 들어 있다. 금액처럼 보이는 광고도 버려야 한다.
					['특가 광고', 'ios.lottecard', '(광고)[~15%쿠폰]단 하루 하기스 띵샵 특가\n[29%]보송보송 팬티형 2팩*2박스 65,365원\r\n\r\n※ 수신거부: 전체메뉴-내 카드 정보-알림 설정'],
					['SMS 광고', 'com.google.android.apps.messaging', '[Web발신](광고)NH카드 이벤트 안내'],
					['앞에 개행', 'ios.KBPay', '\n(광고)KB Pay 첫 결제 이벤트'],
					// 2026-11-06 실측. 첫 줄이 카드사 이름이고 파서도 없어 no-parser ⚠️ 가 떴다.
					['이름 줄 뒤 광고', 'ios.KakaoTalk.SamsungCard', '삼성카드\n(광고)[삼성카드] 삼성전자 최대 10만원 할인 LINK 혜택\n\n최대 10만원 결제일할인에 무이자할부까지 이용할 수 있어요.']
				];

				// 첫 줄이 이름 한 단어가 아니면 광고로 보지 않는다 — 거래 줄 뒤의 광고 문구로
				// 거래를 잃으면 안 된다.
				it('거래 줄 다음의 (광고) 는 광고로 거르지 않는다', async () => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction({ packageName: 'ios.KBPay', text: '\n[KB Pay 사용 알림] 신용 6036 09/02 16:13 14,160원 11번가 승인\n(광고)이벤트' });
					const lines = log.mock.calls.map((c) => c.map(String).join(' '));
					log.mockRestore();

					// Assert
					expect(lines.some((l) => l.includes('advertisement'))).toBe(false);
				});

				test.each(ADS)('%s 를 거래 없이 버린다', async (_label, packageName, text) => {
					// Act
					const result = await addTransaction({ packageName, text });

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				test.each(ADS)('%s 는 푸시를 보내지 않는다', async (_label, packageName, text) => {
					// Act
					await addTransaction({ packageName, text });

					// Assert
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});

				it('광고로 버린 것을 로그에 남긴다', async () => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction({ packageName: 'ios.lottecard', text: ADS[0][2] });
					const lines = log.mock.calls.map((c) => c.map(String).join(' '));
					log.mockRestore();

					// Assert
					expect(lines.some((l) => l.includes('[notify] skipped') && l.includes('advertisement')))
						.toBe(true);
				});
			});

			// 거래가 아닌 안내 알림. 금액이 아예 없으면 거래일 수 없다.
			//
			// 예전에는 ⚠️ '파싱 실패' 로 떠서 진짜 파서 고장과 섞였다.
			// 문구 키워드로 막으면 카드사가 새 안내를 만들 때마다 새 규칙이
			// 필요하다. 금액 유무로 가른다.
			describe('금액 없는 안내 알림', () => {
				// 2026-09-03 22:24 / 2026-09-04 09:32 실측 원문.
				const NOTICES = [
					['행운박스 이용안내', 'ios.lottecard', '행운박스 이용안내\n쿠팡 행운박스 참여가 완료되었습니다.'],
					['모바일교환권 안내', 'ios.lottecard', '오은미님, 7월 행운박스 모바일교환권 보내드려요.\n참여하신 이벤트: 26년 7월 쿠팡 행운박스 리워드\r\n내가 받은 모바일교환권 확인하기'],
					['숫자만 있는 안내', 'ios.KBPay', 'KB Pay 앱 업데이트 안내\n버전 26.9 배포'],
					// 2026-12-29 실측. 5.25% 의 소수점이 금액으로 판정돼 ⚠️ 가 떴다.
					['금리 프로모션', 'ios.Banking', 'Get a boosted 5.25% APY for 90 days\nSet up direct deposit by Feb 26, 2027 to boost your Checking and Savings.']
				];

				test.each(NOTICES)('%s 는 거래를 만들지 않는다', async (_label, packageName, text) => {
					// Act
					const result = await addTransaction({ packageName, text });

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				test.each(NOTICES)('%s 는 푸시를 보내지 않는다', async (_label, packageName, text) => {
					// Act
					await addTransaction({ packageName, text });

					// Assert
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});

				it('no-amount 로 로그를 남긴다', async () => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction({ packageName: NOTICES[1][1], text: NOTICES[1][2] });
					const lines = log.mock.calls.map((c) => c.map(String).join(' '));
					log.mockRestore();

					// Assert
					expect(lines.some((l) => l.includes('[notify] skipped') && l.includes('no-amount')))
						.toBe(true);
				});

				// 여기가 핵심이다. 금액이 있으면 파서 고장을 계속 알려야 한다.
				test.each([
					['원화', 'ios.lottecard', '알 수 없는 형식\n12,345원 뭔가'],
					['달러', 'com.usbank.mobilebanking', 'SOMETHING WEIRD $44.84 happened'],
					['소수점', 'ios.KBPay', '이상한 형식 44.84 어쩌구']
				])('%s 금액이 있으면 ⚠️ 를 그대로 띄운다', async (_label, packageName, text) => {
					// Act
					await addTransaction({ packageName, text });

					// Assert
					expect(messaging.sendNotification.mock.calls
						.some(([t]) => String(t).includes('⚠️'))).toBe(true);
				});

				// 실제 거래 알림이 이 규칙에 걸리면 거래를 조용히 잃는다.
				it('실제 거래 알림은 걸리지 않는다', async () => {
					// Act
					await addTransaction({
						packageName: 'com.usbank.mobilebanking',
						text: 'PURCHASE SKYPASS Visa Signature® Card 2901 SOME MERCHANT $12.34.'
					});

					// Assert
					expect(transactionService.addTransaction).toHaveBeenCalled();
				});
			});

			// 롯데카드 후불교통 이용금액 안내. KB 와 달리 실제 승인일이 온다.
			describe('iOS 롯데카드 후불교통', () => {
				// 2026-09-03 10:01 실측 원문.
				const REAL = '오*미님의 08월 후불교통 이용금액이에요!\n교통카드는 2번 이용해 3,300원이 나왔어요. \r\n이용금액은 09월 02일에 승인되었어요.';
				const lotte = (text) => ({ packageName: 'ios.lottecard', text });

				it('승인일에 생활비카드 교통비로 기록한다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-09-03T10:01:00+09:00'));

					// Act
					await addTransaction(lotte(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						_id: '2026-09-02:생활비카드:후불교통',
						date: '2026-09-02',
						amount: -3300,
						payee: '후불교통',
						accountId: 'account:CCard:생활비카드',
						category: '교통비',
						subcategory: '대중교통',
						memo: '2번'
					});
				});

				// 승인일은 지난 날짜다. 연초에 지난해 12월 안내가 오면 올해로 떨어진다.
				it('연초에 오는 지난해 승인일을 되돌린다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2027-01-05T10:01:00+09:00'));

					// Act
					await addTransaction(lotte('오*미님의 12월 후불교통 이용금액이에요!\n교통카드는 9번 이용해 12,100원이 나왔어요.\n이용금액은 12월 28일에 승인되었어요.'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].date).toBe('2026-12-28');
				});

				// KB 와 같은 dedupeKey 를 쓰지만 계좌가 달라 _id 가 겹치지 않는다.
				it('KB 후불교통과 _id 가 겹치지 않는다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-09-03T10:01:00+09:00'));

					// Act
					await addTransaction(lotte(REAL));
					const lotteId = transactionService.addTransaction.mock.calls[0][0]._id;
					jest.clearAllMocks();
					transactionService.getAllTransactions.mockResolvedValue([]);
					await addTransaction({
						packageName: 'ios.KBPay',
						text: '\nKB국민카드\n후불교통(신용)\n28건 51,250원\n09/15 결제예정 '
					});

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]._id).not.toBe(lotteId);
				});

				// 금액이나 승인일이 없으면 거래를 만들지 않는다.
				test.each([
					['금액 없음', '오*미님의 08월 후불교통 이용금액이에요!\n이용금액은 09월 02일에 승인되었어요.'],
					['승인일 없음', '오*미님의 08월 후불교통 이용금액이에요!\n교통카드는 2번 이용해 3,300원이 나왔어요.']
				])('%s 이면 거래를 만들지 않는다', async (_label, text) => {
					// Act
					await addTransaction(lotte(text));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 일반 승인 알림이 이 분기에 걸려서는 안 된다.
				it('일반 승인 알림은 그대로 처리한다', async () => {
					// Act
					await addTransaction(lotte('\n씨유(CU)동탄지오점\n1,650원 승인\nLOCA LIKIT 2.0(7*2*)\n일시불, 09/03 17:18\n누적금액 882,380원'));

					// Assert
					const saved = transactionService.addTransaction.mock.calls[0][0];
					expect(saved.payee).toBe('씨유(CU)동탄지오점');
					expect(saved.amount).toBe(-1650);
					expect(saved._id).not.toContain('후불교통');
				});
			});

			// 롯데카드 이용대금 안내. 청구서 확정 안내라 거래가 아니다.
			describe('iOS 롯데카드 이용대금 안내', () => {
				// 2026-09-14 13:01 실측 원문.
				const REAL = '이용대금 안내 (09/10) 기준\n09/21 신한 978,135원 결제 예정입니다.';
				const lotte = (text) => ({ packageName: 'ios.lottecard', text });

				it('거래를 만들지 않는다', async () => {
					// Act
					await addTransaction(lotte(REAL));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 이게 이 분기를 만든 이유다. 예전에는 ⚠️ 가 떴다.
				it('⚠️ 대신 결제 예정 알림을 보낸다', async () => {
					// Act
					await addTransaction(lotte(REAL));

					// Assert
					const [title, text] = messaging.sendNotification.mock.calls[0];
					expect(title).toBe('💳 결제 예정');
					expect(text).toContain('생활비카드 9/21 978,135원 결제 예정');
					expect(text).toContain('신한 출금 · 09/10 기준');
				});

				// 결제예정일은 앞을 보는 날짜다. 연말에 오면 내년으로 넘어간다.
				it('연말에 오는 내년 결제예정일을 넘긴다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-12-27T13:01:00+09:00'));

					// Act
					await addTransaction(lotte('이용대금 안내 (12/24) 기준\n01/21 신한 500,000원 결제 예정입니다.'));

					// Assert
					expect(messaging.sendNotification.mock.calls[0][1]).toContain('생활비카드 1/21');
				});

				// 은행명 없이 오는 형태도 받는다.
				it('은행명이 없어도 알린다', async () => {
					// Act
					await addTransaction(lotte('이용대금 안내 (09/10) 기준\n09/21 978,135원 결제 예정입니다.'));

					// Assert
					const text = messaging.sendNotification.mock.calls[0][1];
					expect(text).toContain('생활비카드 9/21 978,135원 결제 예정');
					expect(text).not.toContain('출금');
				});

				// 일반 승인 알림이 이 분기에 걸려서는 안 된다.
				it('일반 승인 알림은 그대로 처리한다', async () => {
					// Act
					await addTransaction(lotte('\n씨유(CU)동탄지오점\n1,650원 승인\nLOCA LIKIT 2.0(7*2*)\n일시불, 09/03 17:18\n누적금액 882,380원'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].amount).toBe(-1650);
				});
			});

			// 롯데카드 결제대금 인출 안내. 예고된 청구액이 실제로 빠져나간
			// 통지지 거래가 아니다.
			describe('iOS 롯데카드 결제대금 인출 안내', () => {
				// 2026-09-22 10:11 실측 원문.
				const REAL = '결제대금 인출 안내\n09월 결제대금 978,135원 중 978,135원 09/21 출금되었습니다.';
				const lotte = (text) => ({ packageName: 'ios.lottecard', text });

				// 개별 승인이 이미 원장에 있어 여기서 적으면 두 번 세는 셈이 된다.
				it('거래를 만들지 않는다', async () => {
					// Act
					await addTransaction(lotte(REAL));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 이게 이 분기를 만든 이유다. 예전에는 ⚠️ 가 떴다.
				it('⚠️ 대신 출금 알림을 보낸다', async () => {
					// Act
					await addTransaction(lotte(REAL));

					// Assert
					const [title, text] = messaging.sendNotification.mock.calls[0];
					expect(title).toBe('💸 결제대금 출금');
					expect(text).toContain('생활비카드 9/21 978,135원 출금');
					expect(text).toContain('09월 결제대금');
					// 전액 출금이라 청구액을 따로 보여 줄 이유가 없다.
					expect(text).not.toContain('청구');
				});

				// 일부만 빠져나가면 남은 금액이 있다는 뜻이라 청구액도 보여 준다.
				it('일부만 출금되면 청구액을 함께 알린다', async () => {
					// Act
					await addTransaction(lotte('결제대금 인출 안내\n09월 결제대금 978,135원 중 500,000원 09/21 출금되었습니다.'));

					// Assert
					const text = messaging.sendNotification.mock.calls[0][1];
					expect(text).toContain('생활비카드 9/21 500,000원 출금');
					expect(text).toContain('청구 978,135원');
				});

				// '중' 없이 금액이 한 번만 오는 형태도 받는다.
				it('청구액 없이 출금액만 와도 알린다', async () => {
					// Act
					await addTransaction(lotte('결제대금 인출 안내\n09월 결제대금 978,135원 09/21 출금되었습니다.'));

					// Assert
					const text = messaging.sendNotification.mock.calls[0][1];
					expect(text).toContain('생활비카드 9/21 978,135원 출금');
					expect(text).not.toContain('청구');
				});

				// 출금일은 이미 지난 날짜다. 연초에 오면 지난해로 돌아간다.
				it('연초에 오는 지난해 출금일을 되돌린다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2027-01-03T10:11:00+09:00'));

					// Act
					await addTransaction(lotte('결제대금 인출 안내\n12월 결제대금 500,000원 중 500,000원 12/28 출금되었습니다.'));

					// Assert
					expect(messaging.sendNotification.mock.calls[0][1]).toContain('생활비카드 12/28');
				});

				// 이용대금 안내(결제 예정)와 섞이면 안 된다.
				it('이용대금 안내는 여전히 결제 예정으로 알린다', async () => {
					// Act
					await addTransaction(lotte('이용대금 안내 (09/10) 기준\n09/21 신한 978,135원 결제 예정입니다.'));

					// Assert
					expect(messaging.sendNotification.mock.calls[0][0]).toBe('💳 결제 예정');
				});
			});

			// 취소 알림. 원장은 건드리지 않고 후보만 알린다.
			//
			// 자동 적용을 포기한 근거는 실측이다 — 2026년 카드 거래 248건 중
			// 81건(32.7%)이 '계좌 + 날짜 + 상호' 가 같은 묶음에 있고, 부분취소는
			// 금액 조건이 상한만 걸어주므로 후보가 안 갈린다.
			describe('iOS KB Pay 부분취소', () => {
				// 2026-09-04 09:02 실측 원문.
				const REAL = '\n[KB국민카드] 8033 오*미님 쿠팡(쿠페이)-쿠 08/31 이용건 09/03 부분취소(-22,900원)';
				const cancelBody = (text) => ({ packageName: 'ios.KBPay', text });

				// 알림에 저장된 payee 보다 상호가 길게 온다. 08-31 에 쿠팡 결제가
				// 둘인데 하나는 이미 0원이라 취소액을 흡수할 수 없다.
				const ORIGINAL = {
					_id: '2026-08-31:KB카드오은미:fc2c6df0',
					date: '2026-08-31',
					accountId: 'account:CCard:KB카드오은미',
					amount: -42090,
					payee: '쿠팡'
				};
				const ZEROED = {
					_id: '2026-08-31:KB카드오은미:ac662c00',
					date: '2026-08-31',
					accountId: 'account:CCard:KB카드오은미',
					amount: 0,
					payee: '쿠팡',
					memo: '취소:15690'
				};

				beforeEach(() => {
					jest.setSystemTime(new Date('2026-09-04T09:02:00+09:00'));
					transactionService.getAllTransactions.mockResolvedValue([ORIGINAL, ZEROED]);
				});

				it('거래를 만들지 않는다', async () => {
					// Act
					const result = await addTransaction(cancelBody(REAL));

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 원장을 자동으로 고치지 않는 것이 이 기능의 핵심이다.
				it('원거래를 고치지 않는다', async () => {
					// Act
					await addTransaction(cancelBody(REAL));

					// Assert
					expect(ORIGINAL.amount).toBe(-42090);
					expect(notificationService.addNotification).not.toHaveBeenCalled();
				});

				it('후보와 취소 후 금액을 푸시로 알린다', async () => {
					// Act
					await addTransaction(cancelBody(REAL));

					// Assert
					const [title, text] = messaging.sendNotification.mock.calls[0];
					expect(title).toBe('🔁 취소 확인 필요');
					expect(text).toContain('KB카드오은미');
					expect(text).toContain('부분취소 22,900원');
					expect(text).toContain('쿠팡(쿠페이)-쿠');
					expect(text).toContain('후보 1건');
					// -42,090 + 22,900 = -19,190
					expect(text).toContain('-42,090 → -19,190');
				});

				// 이미 0원인 건은 취소액을 흡수할 수 없다. 푸시 문구로는 가릴 수
				// 없어(-42,090 → 안에 '0 → ' 가 들어 있다) 로그의 후보 목록을 본다.
				it('금액이 부족한 건은 후보에서 뺀다', async () => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction(cancelBody(REAL));
					const line = log.mock.calls.map((c) => c.map(String).join(' '))
						.find((l) => l.includes('[notify] skipped'));
					log.mockRestore();

					// Assert
					expect(line).toContain(ORIGINAL._id);
					expect(line).not.toContain(ZEROED._id);
					expect(messaging.sendNotification.mock.calls[0][1]).toContain('후보 1건');
				});

				// 파싱 실패와 구분돼야 한다.
				it('⚠️ 대신 취소로 로그를 남긴다', async () => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction(cancelBody(REAL));
					const lines = log.mock.calls.map((c) => c.map(String).join(' '));
					log.mockRestore();

					// Assert
					expect(lines.some((l) => l.includes('[notify] skipped') && l.includes('cancellation')))
						.toBe(true);
					expect(messaging.sendNotification.mock.calls
						.some(([t]) => String(t).includes('⚠️'))).toBe(false);
				});

				it('후보가 여럿이면 모두 보여준다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([
						{ ...ORIGINAL, _id: 'a', amount: -68400 },
						{ ...ORIGINAL, _id: 'b', amount: -30750 },
						{ ...ORIGINAL, _id: 'c', amount: -22950 }
					]);

					// Act
					await addTransaction(cancelBody(REAL));

					// Assert
					const [, text] = messaging.sendNotification.mock.calls[0];
					expect(text).toContain('후보 3건');
					// 금액이 작은 것부터 — 순위를 주장하지 않고 나열만 한다.
					expect(text.indexOf('-22,950')).toBeLessThan(text.indexOf('-68,400'));
				});

				it('후보가 없으면 그렇다고 알린다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);

					// Act
					await addTransaction(cancelBody(REAL));

					// Assert
					expect(messaging.sendNotification.mock.calls[0][1])
						.toContain('후보를 찾지 못했습니다');
				});

				// 이용일과 거래 날짜가 어긋나는 경우가 있다.
				it('정확한 날짜에 없으면 ±3일로 넓힌다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([
						{ ...ORIGINAL, date: '2026-09-01' }
					]);

					// Act
					await addTransaction(cancelBody(REAL));

					// Assert
					const [, text] = messaging.sendNotification.mock.calls[0];
					expect(text).toContain('이용일 ±3일');
					expect(text).toContain('2026-09-01');
				});

				// 모르는 카드번호는 엉뚱한 계좌를 뒤지게 된다.
				it('모르는 카드번호는 처리하지 않는다', async () => {
					// Act
					await addTransaction(cancelBody('\n[KB국민카드] 9999 오*미님 쿠팡 08/31 이용건 09/03 부분취소(-22,900원)'));

					// Assert
					expect(messaging.sendNotification)
						.toHaveBeenCalledWith('⚠️ Transaction', 'Failed to parse transaction', 'receipt');
				});

				// 일반 승인 알림이 이 분기에 걸려서는 안 된다.
				it('일반 승인 알림은 그대로 처리한다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);

					// Act
					await addTransaction(cancelBody('\nKB국민카드8033승인 오*미님 21,970원 일시불 09/03 22:24 쿠팡(쿠페이) 누적493,185원'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -21970, payee: '쿠팡(쿠페이)' });
				});
			});

			// 후불교통 청구 예정액. 탈 때마다 오지 않고 한 건으로 모여서 온다.
			// iOS 하이패스 알림. 구간은 상호가 아니라 메모로 남긴다.
			describe('iOS 하이패스', () => {
				// 2026-09-25 07:17 실측 원문. 이 건은 0원이다.
				const REAL = '하이패스카드 사용내역 알림\n2026/09/25 07:14:45 기흥-서울 0원';
				const ex = (text) => ({ packageName: 'ios.ex', title: 'EX', text });

				it('KB카드에 도로비로 기록하고 구간을 메모에 남긴다', async () => {
					// Act
					await addTransaction(ex('하이패스카드 사용내역 알림\n2026/09/25 07:14:45 기흥-서울 1,100원'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: '2026-09-25',
						amount: -1100,
						payee: '도로비',
						accountId: 'account:CCard:KB카드',
						category: '교통비',
						subcategory: '도로비&주차비',
						memo: '기흥-서울'
					});
				});

				// 본문에 날짜가 있으므로 시스템 날짜를 쓰면 안 된다. 새벽 통행이
				// 다음 날 알림으로 오면 하루가 밀린다.
				it('시스템 날짜가 아니라 본문 날짜로 적는다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-09-26T09:00:00+09:00'));

					// Act
					await addTransaction(ex('하이패스카드 사용내역 알림\n2026/09/25 23:58:01 서울-기흥 1,100원'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].date).toBe('2026-09-25');
				});

				// 분류가 확정적이라 Gemini 가 덮어써선 안 된다.
				it('Gemini 에 묻지 않는다', async () => {
					// Arrange
					mockSendMessage.mockResolvedValue({ response: { text: () => '식비' } });

					// Act
					await addTransaction(ex('하이패스카드 사용내역 알림\n2026/09/25 07:14:45 기흥-서울 1,100원'));

					// Assert
					expect(mockSendMessage).not.toHaveBeenCalled();
				});

				// 0원 통행은 지출이 아니다.
				it('0원이면 거래를 만들지 않는다', async () => {
					// Act
					const result = await addTransaction(ex(REAL));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(result).toBe(false);
				});

				// 파서 고장과 섞이면 안 되므로 ⚠️ 를 띄우지 않고 로그만 남긴다.
				it('0원이어도 ⚠️ 를 띄우지 않는다', async () => {
					// Arrange
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction(ex(REAL));

					// Assert
					expect(messaging.sendNotification).not.toHaveBeenCalled();
					expect(log.mock.calls.map((c) => c.map(String).join(' '))
						.some((l) => l.includes('[notify] skipped') && l.includes('zero-amount'))).toBe(true);
				});

				// 제어 값이 문서로 새면 안 된다.
				it('제어 값을 문서에 넣지 않는다', async () => {
					// Act
					await addTransaction(ex('하이패스카드 사용내역 알림\n2026/09/25 07:14:45 기흥-서울 1,100원'));

					// Assert
					const saved = transactionService.addTransaction.mock.calls[0][0];
					expect(saved).not.toHaveProperty('fixedCategory');
					expect(saved).not.toHaveProperty('options');
				});

				// 형식이 아예 다르면 파싱하지 않는다 — 안내 문구가 올 수 있다.
				it('날짜와 금액이 없으면 거래를 만들지 않는다', async () => {
					// Act
					await addTransaction(ex('하이패스카드 사용내역 알림\n조회 서비스 점검 안내'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});
			});

			// 결제금액 안내. 거래가 아니라 '💳 결제 예정' 으로 알린다.
			describe('iOS KB Pay 결제금액 안내', () => {
				// 2026-11-05 실측 원문 두 건.
				const OH = '\n[KB국민카드]오은미님 11/16 결제금액 598,258원. 감사합니다. (11/03기준) ';
				const KIM = '\n[KB국민카드]김정심님 11/16 결제금액 58,440원. 포인트리잔액1,738(11/03기준) ';
				const kb = (text) => ({ packageName: 'ios.KBPay', text });

				beforeEach(() => {
					jest.setSystemTime(new Date('2026-11-05T10:19:00+09:00'));
				});

				test.each([
					['오은미', OH, 'KB카드오은미 11/16 598,258원 결제 예정\n11/03 기준'],
					['김정심', KIM, 'KB카드 11/16 58,440원 결제 예정\n11/03 기준']
				])('%s 안내를 결제 예정으로 알린다', async (_label, text, body) => {
					// Act
					const result = await addTransaction(kb(text));

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).toHaveBeenCalledWith('💳 결제 예정', body, 'receipt');
				});

				it('모르는 이름도 버리지 않고 이름을 붙여 알린다', async () => {
					// Act
					await addTransaction(kb('\n[KB국민카드]홍길동님 11/16 결제금액 1,000원. 감사합니다. (11/03기준) '));

					// Assert
					expect(messaging.sendNotification).toHaveBeenCalledWith('💳 결제 예정', 'KB국민카드 홍길동 11/16 1,000원 결제 예정\n11/03 기준', 'receipt');
				});

				it('연말에 오는 다음 해 결제일을 넘긴다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-12-28T10:00:00+09:00'));
					const log = jest.spyOn(console, 'log').mockImplementation(() => {});

					// Act
					await addTransaction(kb('\n[KB국민카드]김정심님 01/16 결제금액 58,440원. 감사합니다. (12/26기준) '));
					const lines = log.mock.calls.map((c) => c.map(String).join(' '));
					log.mockRestore();

					// Assert
					expect(lines.some((l) => l.includes('"reason":"statement"') && l.includes('"dueDate":"2027-01-16"'))).toBe(true);
				});
			});

			describe('iOS KB Pay 후불교통', () => {
				// 2026-09-03 실측 원문.
				const REAL = '\nKB국민카드\n후불교통(신용)\n28건 51,250원\n09/15 결제예정 ';
				const transit = (text) => ({ packageName: 'ios.KBPay', text });

				it('결제예정일에 교통비로 기록한다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-09-03T10:20:00+09:00'));

					// Act
					await addTransaction(transit(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: '2026-09-15',
						amount: -51250,
						payee: '후불교통',
						accountId: 'account:CCard:KB카드',
						category: '교통비',
						subcategory: '대중교통',
						memo: '28건'
					});
				});

				// dedupeKey 가 _id 로 들어가야 같은 청구건이 한 건으로 모인다.
				it('_id 에 uuid 대신 dedupeKey 를 쓴다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-09-03T10:20:00+09:00'));

					// Act
					await addTransaction(transit(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]._id)
						.toBe('2026-09-15:KB카드:후불교통');
				});

				// 제어 값은 transaction 밖(options)에 있어야 문서로 새지 않는다.
				it('제어 값을 문서에 넣지 않는다', async () => {
					// Act
					await addTransaction(transit(REAL));

					// Assert
					const saved = transactionService.addTransaction.mock.calls[0][0];
					expect(saved).not.toHaveProperty('dedupeKey');
					expect(saved).not.toHaveProperty('fixedCategory');
					expect(saved).not.toHaveProperty('options');
				});

				// findCategoryByPayee 는 이력이 없으면 Gemini 답으로 파서의 분류를
				// 덮는다. 후불교통은 확정적이라 물어선 안 된다.
				it('Gemini 에 묻지 않고 교통비로 둔다', async () => {
					// Arrange
					mockSendMessage.mockResolvedValue({ response: { text: () => '식비' } });

					// Act
					await addTransaction(transit(REAL));

					// Assert
					expect(mockSendMessage).not.toHaveBeenCalled();
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						category: '교통비',
						subcategory: '대중교통'
					});
				});

				// 건수가 늘어 다시 온다. 새로 쌓으면 지출이 두 배가 된다.
				describe('같은 청구건이 다시 올 때', () => {
					const existing = {
						_id: '2026-09-15:KB카드:후불교통',
						_rev: '3-abc',
						date: '2026-09-15',
						amount: -51250,
						payee: '후불교통',
						category: '교통비',
						subcategory: '대중교통',
						memo: '28건'
					};

					beforeEach(() => {
						jest.setSystemTime(new Date('2026-09-10T10:20:00+09:00'));
						transactionService.getAllTransactions.mockResolvedValue([existing]);
					});

					it('_rev 를 실어 갱신한다', async () => {
						// Act
						await addTransaction(transit('\nKB국민카드\n후불교통(신용)\n35건 62,400원\n09/15 결제예정 '));

						// Assert
						expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
							_id: '2026-09-15:KB카드:후불교통',
							_rev: '3-abc',
							amount: -62400,
							memo: '35건'
						});
					});

					// 손으로 고친 분류를 알림이 되돌려 놓으면 고칠 방법이 없어진다.
					it('사용자가 고친 분류를 유지한다', async () => {
						// Act
						await addTransaction(transit('\nKB국민카드\n후불교통(신용)\n35건 62,400원\n09/15 결제예정 '));

						// Assert
						expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
							category: '교통비',
							subcategory: '대중교통'
						});
					});
				});

				// 결제예정일은 앞을 보는 날짜다. MM/DD 만 오므로 해를 넘길 때
				// 올해로 떨어진다.
				it('연말에 오는 다음 해 결제예정일을 넘긴다', async () => {
					// Arrange
					jest.setSystemTime(new Date('2026-12-20T10:20:00+09:00'));

					// Act
					await addTransaction(transit('\nKB국민카드\n후불교통(신용)\n12건 21,000원\n01/15 결제예정 '));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].date).toBe('2027-01-15');
				});

				// 2026-11-03 실측. '후불교통(신용)' 이 '교통(신용)' 으로 바뀌고 하이패스
				// 합계가 같은 알림에 붙어 왔다.
				describe('교통(신용) + 하이패스 형식', () => {
					const NEW = '\nKB국민카드\n교통(신용) 6건 10,900원\n하이패스 14건 28,840원\n11/16 결제예정 ';

					beforeEach(() => {
						jest.setSystemTime(new Date('2026-11-03T10:22:00+09:00'));
					});

					it('교통(신용)만 후불교통으로 기록한다', async () => {
						// Act
						const result = await addTransaction(transit(NEW));

						// Assert
						expect(result).toBe(true);
						expect(transactionService.addTransaction).toHaveBeenCalledTimes(1);
						expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
							_id: '2026-11-16:KB카드:후불교통',
							date: '2026-11-16',
							amount: -10900,
							payee: '후불교통',
							category: '교통비',
							subcategory: '대중교통'
						});
					});

					// 하이패스는 통행마다 '도로비'로 이미 기록된다. 합계를 또 적으면 두 번 잡힌다.
					it('하이패스 합계는 기록하지 않는다', async () => {
						// Act
						await addTransaction(transit(NEW));

						// Assert
						const amounts = transactionService.addTransaction.mock.calls.map((c) => c[0].amount);
						expect(amounts).not.toContain(-28840);
					});

					const toll = (date, amount, extra = {}) =>
						({ _id: `${date}:x:${amount}`, _rev: '1-a', date, amount, payee: '도로비', accountId: 'account:CCard:KB카드', ...extra });
					const marked = () => (transactionService.updateTransactions.mock.calls[0] || [[]])[0];

					it('하이패스 청구액을 메모에 남긴다', async () => {
						// Act
						await addTransaction(transit(NEW));

						// Assert
						expect(transactionService.addTransaction.mock.calls[0][0].memo).toBe('6건 · 하이패스 14건 28,840원');
					});

					// 전월보다 앞선 통행(09-23)도 늦게 청구될 수 있어 정산 안 된 건은 모두 센다.
					it('정산 안 된 도로비 합계와 같으면 일치로 알린다', async () => {
						// Arrange
						transactionService.getAllTransactions.mockResolvedValue([
							toll('2025-07-20', -1640000, { tollBilled: 'legacy' }), // 건별 기록 전의 도로비
							toll('2026-08-20', -5000, { tollBilled: '2026-09-15' }), // 이전 청구에 정산됨
							toll('2026-09-23', -2800),
							toll('2026-10-02', -20000),
							toll('2026-10-31', -6040),
							toll('2026-11-01', -5000), // 다음 청구
							toll('2026-10-11', -5000, { accountId: 'account:CCard:생활비카드' }) // 다른 카드
						]);

						// Act
						await addTransaction(transit(NEW));

						// Assert
						expect(messaging.sendNotification).toHaveBeenCalledWith(
							'✅ 하이패스 청구 일치',
							'KB카드 하이패스 청구 28,840원(14건) = 10/31까지 미청구 도로비 28,840원',
							'receipt',
							'transactions'
						);
					});

					it('일치하면 대조한 도로비에 정산 표시를 남긴다', async () => {
						// Arrange
						transactionService.getAllTransactions.mockResolvedValue([
							toll('2026-09-23', -2800),
							toll('2026-10-02', -26040),
							toll('2026-11-01', -5000)
						]);

						// Act
						await addTransaction(transit(NEW));

						// Assert
						expect(marked().map((t) => [t.date, t.tollBilled, t._rev])).toEqual([
							['2026-09-23', '2026-11-16', '1-a'],
							['2026-10-02', '2026-11-16', '1-a']
						]);
					});

					// 같은 청구가 다시 와도 이미 표시한 건을 미청구로 다시 센다.
					it('같은 청구를 다시 받아도 일치하고 다시 표시하지 않는다', async () => {
						// Arrange
						transactionService.getAllTransactions.mockResolvedValue([
							toll('2026-09-23', -2800, { tollBilled: '2026-11-16' }),
							toll('2026-10-02', -26040, { tollBilled: '2026-11-16' })
						]);

						// Act
						await addTransaction(transit(NEW));

						// Assert
						expect(messaging.sendNotification.mock.calls.map((c) => c[0])).toContain('✅ 하이패스 청구 일치');
						expect(marked()).toEqual([]);
					});

					// 불일치면 표시하지 않는다 — 늦게 청구된 통행은 다음 청구에서 함께 맞춰진다.
					it('다르면 차이와 함께 불일치로 알리고 표시하지 않는다', async () => {
						// Arrange
						transactionService.getAllTransactions.mockResolvedValue([
							toll('2026-10-02', -20000),
							toll('2026-10-11', -6040)
						]);

						// Act
						await addTransaction(transit(NEW));

						// Assert
						expect(messaging.sendNotification).toHaveBeenCalledWith(
							'⚠️ 하이패스 청구 불일치',
							'KB카드 하이패스 청구 28,840원(14건) ≠ 10/31까지 미청구 도로비 26,040원\n차이 +2,800원',
							'receipt',
							'transactions'
						);
						expect(transactionService.updateTransactions).not.toHaveBeenCalled();
					});

					// 하이패스 줄이 없는 예전 형식에는 확인 알림을 보내지 않는다.
					it('하이패스 줄이 없으면 확인하지 않는다', async () => {
						// Act
						await addTransaction(transit(REAL));

						// Assert
						const titles = messaging.sendNotification.mock.calls.map((c) => c[0]);
						expect(titles.some((t) => t.includes('하이패스'))).toBe(false);
					});

					it('확인 값을 문서에 넣지 않는다', async () => {
						// Act
						await addTransaction(transit(NEW));

						// Assert
						expect(transactionService.addTransaction.mock.calls[0][0]).not.toHaveProperty('tollCheck');
					});
				});

				// 기존 두 형식이 이 분기에 걸려서는 안 된다.
				it('일반 승인 알림은 그대로 처리한다', async () => {
					// Act
					await addTransaction(transit('\n[KB Pay 사용 알림] 신용 6036 09/02 16:13 14,160원 11번가 승인 '));

					// Assert
					const saved = transactionService.addTransaction.mock.calls[0][0];
					expect(saved.payee).toBe('11번가');
					expect(saved._id).not.toContain('후불교통');
				});
			});

			// iOS NH Pay. 급여계좌로 기록한다 — SMS 로 오는 같은 카드(6*4*)와 같다.
			//
			// 줄바꿈으로 오는지 공백으로 오는지 확실하지 않아 둘 다 받는다.
			describe('카카오톡 삼성카드', () => {
				const ss = (text) => ({ packageName: 'ios.KakaoTalk.SamsungCard', title: 'SansungCard', text });
				// 2026-12-27 실측. 파서가 없어 'Failed to find parser' ⚠️ 가 떴다.
				const REAL = '삼성카드\n삼성카드 김*심님 전자상거래이용\n12/27 08:18 에스케이플래 7,500원';

				it('이용 알림을 급여계좌로 기록한다', async () => {
					// Act
					await addTransaction(ss(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: moment('12/27', 'MM/DD').format('YYYY-MM-DD'),
						amount: -7500,
						payee: '에스케이플래',
						accountId: 'account:Bank:급여계좌'
					});
					expect(messaging.sendNotification).not.toHaveBeenCalledWith('⚠️ Transaction', 'Failed to find parser', 'receipt');
				});

				it('상호에 공백이 있어도 금액 앞까지를 상호로 읽는다', async () => {
					// Act
					await addTransaction(ss('삼성카드\n삼성카드 김*심님 일시불승인\n12/27 12:03 스타벅스 강남점 12,300원'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						amount: -12300,
						payee: '스타벅스 강남점'
					});
				});

				it('취소는 원장을 건드리지 않고 후보만 알린다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);

					// Act
					await addTransaction(ss('삼성카드\n삼성카드 김*심님 승인취소\n12/27 08:18 에스케이플래 7,500원'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification.mock.calls[0][0]).toBe('🔁 취소 확인 필요');
				});

				it('금액 줄이 없는 안내문은 잡지 않는다', async () => {
					// Act
					await addTransaction(ss('삼성카드\n[삼성카드] 결제일 안내\n\n김*심회원님 이번 달 결제일은 12/30입니다.'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});
			});

			describe('iOS NH Pay', () => {
				const nh = (text) => ({ packageName: 'ios.NHPay', text });
				// 2026-09-03 실측. 앱 이름 줄이 앞에 붙고 이후 줄은 \r\n 이며
				// 마지막이 '총누적135,486원' 이다.
				const REAL = 'NH농협카드\nNH카드6*4*승인\r\n김*심\r\n11,500원 일시불\r\n09/03 04:49\r\n11번가\r\n총누적135,486원';
				const NEWLINE = 'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도';
				const SPACED = 'NH카드6*4*승인 김*심 52,000원 일시불 08/28 12:03 최선도';

				test.each([
					['줄바꿈 구분', NEWLINE],
					['공백 구분', SPACED],
					['앞에 개행', `\n${NEWLINE}`]
				])('%s 를 급여계좌로 기록한다', async (_label, text) => {
					// Act
					await addTransaction(nh(text));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: moment('08/28', 'MM/DD').format('YYYY-MM-DD'),
						amount: -52000,
						payee: '최선도',
						accountId: 'account:Bank:급여계좌'
					});
				});

				// 2026-11-01 실측. 외화 결제는 금액이 'USD 132.00' 으로 와서 no-transaction 으로 빠졌다.
				// 설정 환율로 원화 환산하고, 원래 금액과 환율을 메모에 남긴다.
				it('해외승인(USD)을 설정 환율로 환산해 기록한다', async () => {
					// Arrange
					settingService.getExchangeRate.mockResolvedValue(1345.05);

					// Act
					const result = await addTransaction(nh('NH농협카드\nNH카드6*4*해외승인\r\n김*심\r\nUSD 132.00 일시불\r\n11/01 15:20\r\naliexpress\r\n총누적290,906원'));

					// Assert
					expect(result).toBe(true);
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: moment('11/01', 'MM/DD').format('YYYY-MM-DD'),
						amount: -Math.round(132 * 1345.05),
						payee: 'aliexpress',
						memo: 'USD 132.00 @1,345.05',
						accountId: 'account:Bank:급여계좌'
					});
				});

				it('해외승인인데 환율이 없으면 거래를 만들지 않는다', async () => {
					// Arrange
					settingService.getExchangeRate.mockResolvedValue(undefined);

					// Act
					await addTransaction(nh('NH카드6*4*해외승인\n김*심\nUSD 132.00 일시불\n11/01 15:20\naliexpress'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 2026-10-27 실측. 개별 승인은 이미 기록돼 있어 대금 출금은 적지 않는다.
				// 파서가 몰라 ⚠️ 푸시가 갔다.
				it('카드대금 납부 안내는 거래도 ⚠️ 도 만들지 않는다', async () => {
					// Act
					const result = await addTransaction(nh('NH농협카드\n[농협카드] 김*심님 10/26 2,962,936원 카드대금 정상 납부(결제) 되었습니다.'));

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});

				// 실측 원문. '총누적' 을 못 떼서 payee 가
				// '11번가 총누적135,486원' 으로 기록된 적이 있다.
				it('실측 원문의 총누적 필드를 떼어낸다', async () => {
					// Act
					await addTransaction(nh(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: '2026-09-03',
						amount: -11500,
						payee: '11번가',
						accountId: 'account:Bank:급여계좌'
					});
				});

				test.each([
					['이름에 님', 'NH카드6*4*승인\n김*심님\n52,000원 일시불\n08/28 12:03\n최선도'],
					['일시불 없음', 'NH카드6*4*승인\n김*심\n52,000원\n08/28 12:03\n최선도'],
					['누적 붙음', 'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도\n누적880,801원'],
					['총누적 붙음', 'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도\n총누적880,801원'],
					['누적금액 붙음', 'NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n최선도\n당월누적880,801']
				])('%s 도 받는다', async (_label, text) => {
					// Act
					await addTransaction(nh(text));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -52000, payee: '최선도' });
				});

				// 상호가 마지막이고 공백이 들어갈 수 있다 — 뒤에서부터 최소 일치시킨다.
				it('상호의 공백을 유지한다', async () => {
					// Act
					await addTransaction(nh('NH카드6*4*승인\n김*심\n52,000원 일시불\n08/28 12:03\n이마트 에브리데이 동탄호수점'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].payee)
						.toBe('이마트 에브리데이 동탄호수점');
				});

				// 카드번호 마스킹은 자리마다 다르고 숫자만 오는 경우도 있다.
				it('마스킹되지 않은 카드번호도 받는다', async () => {
					// Act
					await addTransaction(nh('NH카드6042승인\n김*심\n7,900원 일시불\n01/03 09:05\n스타벅스'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -7900, payee: '스타벅스' });
				});

				test.each([
					['취소', 'NH카드6*4*취소\n김*심\n52,000원 일시불\n08/28 12:03\n최선도'],
					['형식 다름', '[NH카드] 9월 결제예정금액은 1,234,000원입니다']
				])('%s 는 거래를 만들지 않는다', async (_label, text) => {
					// Act
					await addTransaction(nh(text));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// SMS 파서는 텍스트로 매칭한다. ios 를 claim 하지 않아야 순서와
				// 무관하게 각자 자기 알림만 처리한다.
				it('SMS NH 알림은 여전히 SMS 파서가 처리한다', async () => {
					// Act
					await addTransaction({
						packageName: 'com.google.android.apps.messaging',
						text: '[Web발신]\nNH카드6*4*승인\n김*심\n52,000원\n08/28 14:16\n최선도'
					});

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						amount: -52000,
						payee: '최선도',
						accountId: 'account:Bank:급여계좌'
					});
				});
			});

			// iOS 롯데카드. 전부 생활비카드로 기록한다.
			//
			// KB 와 순서가 반대다 — 상호가 첫 줄, 금액·상태가 둘째 줄이다.
			describe('iOS 롯데카드', () => {
				const lotte = (text) => ({ packageName: 'ios.lottecard', text });
				// 실제 수신 문구
				const REAL = '\n십일번가 주식회사\n13,050원 승인\nLOCA LIKIT 2.0(7*2*)\n일시불, 09/02 22:08\n누적금액 880,801원';

				it('실제 문구를 생활비카드로 기록한다', async () => {
					// Act
					await addTransaction(lotte(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: moment('09/02', 'MM/DD').format('YYYY-MM-DD'),
						amount: -13050,
						payee: '십일번가 주식회사',
						accountId: 'account:CCard:생활비카드'
					});
				});

				// iOS 가 한글을 자모로 분해해(NFD) 보내는 경우가 있다. 2026-10-28 17:14 실제 수신분은
				// '원'·'승인'이 분해돼 있어 실제 결제가 no-amount 로 버려졌다.
				it('자모로 분해된(NFD) 한글도 기록하고, 상호는 완성형으로 남긴다', async () => {
					// Arrange
					const nfd = '\n도미노피자남동탄점\n22,500원 승인\nLOCA LIKIT 2.0(7*2*)\n일시불, 10/28 17:14\n누적금액 179,945원'.normalize('NFD');
					expect(nfd).not.toBe(nfd.normalize('NFC'));

					// Act
					await addTransaction({ packageName: 'ios.lottecard', title: 'LotteCard'.normalize('NFD'), text: nfd });

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						date: moment('10/28', 'MM/DD').format('YYYY-MM-DD'),
						amount: -22500,
						payee: '도미노피자남동탄점',
						accountId: 'account:CCard:생활비카드'
					});
					expect(transactionService.addTransaction.mock.calls[0][0].payee).toBe('도미노피자남동탄점'.normalize('NFC'));
				});

				// 상호에 공백이 들어간다 — 첫 줄을 통째로 쓴다.
				it('상호의 공백을 유지한다', async () => {
					// Act
					await addTransaction(lotte('이마트 에브리데이 동탄호수점\n4,980원 승인\nLOCA LIKIT 2.0(7*2*)\n일시불, 09/02 20:25'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -4980, payee: '이마트 에브리데이 동탄호수점' });
				});

				it('할부도 받는다', async () => {
					// Act
					await addTransaction(lotte('\n쿠팡\n120,000원 승인\nLOCA\n3개월, 09/02 20:25\n누적금액 1원'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -120000, payee: '쿠팡' });
				});

				// '누적금액 880,801원' 은 숫자로 시작하지 않아 금액 줄로 오인되지 않는다.
				it('누적금액 줄을 금액으로 읽지 않는다', async () => {
					// Act
					await addTransaction(lotte(REAL));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].amount).toBe(-13050);
				});

				// 상태가 정확히 '승인' 이 아니면 거래를 만들지 않는다. 배열 맨 앞
				// 파서에 의존하지 않고 여기서 독립적으로 막는다.
				test.each(['승인취소', '취소', '부분취소', '취소완료', '거절'])('상태가 %s 면 거래를 만들지 않는다', async (status) => {
					// Act
					await addTransaction(lotte(REAL.replace('13,050원 승인', `13,050원 ${status}`)));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 실측 본문이다. '승인취소' 는 배열 맨 앞 안전망 파서도 잡는 문구라
				// 그쪽이 먼저 빈 결과를 내면 ⚠️ 가 떴다. 롯데는 상호·이용일·금액을
				// 다 읽을 수 있으므로 안전망이 양보하고 여기서 후보를 알린다.
				it('승인취소도 취소 후보를 알린다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);

					// Act
					await addTransaction(lotte('\n(주)지앤미\n59,470원 승인취소\nLOCA LIKIT 2.0(7*2*)\n일시불, 10/01 17:45\n누적금액 904,423원'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).toHaveBeenCalledWith(
						'🔁 취소 확인 필요',
						expect.stringContaining('(주)지앤미'),
						'receipt',
						'transactions'
					);
				});

				// 실측 본문이다. 승인과 달리 시각 없이 날짜만 온다 ('09/26').
				// 시각을 필수로 두던 시절에는 날짜를 못 찾아 파싱 실패로 떨어졌고,
				// 취소인데 ⚠️ 가 떠서 진짜 파서 고장과 구분되지 않았다.
				it('취소완료는 시각이 없어도 취소 후보를 알린다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);

					// Act
					await addTransaction(lotte('(주)지앤미\n64,072원 취소완료\r\nLOCA LIKIT 2.0(7*2*)\r\n09/26'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).toHaveBeenCalledWith(
						'🔁 취소 확인 필요',
						expect.stringContaining('(주)지앤미'),
						'receipt',
						'transactions'
					);
				});

				// 거절은 애초에 원장에 없다. 취소 후보를 뒤져 봐야 나올 게 없어
				// 조용히 버린다 — ⚠️ 도 🔁 도 띄우지 않는다.
				it('거절은 조용히 버린다', async () => {
					// Act
					await addTransaction(lotte(REAL.replace('13,050원 승인', '13,050원 거절')));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});

				// 결제 알림이 아닌 메시지는 금액·상태 줄이나 날짜가 없다.
				test.each([
					['결제예정 안내', '[롯데카드] 9월 결제예정금액은 1,234,000원입니다'],
					['날짜 없음', '\n이마트\n4,980원 승인\nLOCA'],
					['금액 줄이 첫 줄', '\n4,980원 승인\nLOCA\n일시불, 09/02 20:25']
				])('%s 는 거래를 만들지 않는다', async (_label, text) => {
					// Act
					await addTransaction(lotte(text));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				it('ios.lettecard 는 이 파서가 잡지 않는다', async () => {
					// Act
					await addTransaction({ packageName: 'ios.lettecard', text: REAL });

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// KB 카드 알림이 롯데 파서로 새면 안 된다.
				it('KB 카드 알림은 KB 계좌로 간다', async () => {
					// Act
					await addTransaction({
						packageName: 'ios.KBPay',
						text: 'KB국민카드6036승인 김*심님 5,000원 일시불 09/02 16:13 쿠팡 누적50,000'
					});

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].accountId)
						.toBe('account:CCard:KB카드');
				});
			});

			// 한 앱에서 여러 사람의 카드 알림이 온다. 카드번호로 계좌를 가른다.
			describe('KB Pay 카드번호별 계좌', () => {
				const payBody = (card) => ({
					packageName: 'ios.KBPay',
					text: `\n[KB Pay 사용 알림] 신용 ${card} 09/02 16:13 5,000원 쿠팡 승인 `
				});
				const cardBody = (card) => ({
					packageName: 'ios.KBPay',
					text: `KB국민카드${card}승인 김*심님 5,000원 일시불 09/02 16:13 쿠팡 누적50,000`
				});

				test.each([
					['6036', 'account:CCard:KB카드'],
					['8031', 'account:CCard:KB카드'],
					['8033', 'account:CCard:KB카드오은미'],
					['0089', 'account:CCard:KB카드오은미']
				])('KB Pay 형식 %s -> %s', async (card, accountId) => {
					// Act
					await addTransaction(payBody(card));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -5000, payee: '쿠팡', accountId });
				});

				test.each([
					['6036', 'account:CCard:KB카드'],
					['8031', 'account:CCard:KB카드'],
					['8033', 'account:CCard:KB카드오은미'],
					['0089', 'account:CCard:KB카드오은미']
				])('국민카드 형식 %s -> %s', async (card, accountId) => {
					// Act
					await addTransaction(cardBody(card));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -5000, payee: '쿠팡', accountId });
				});

				it('실측 0089 자동납부 알림을 KB카드오은미로 기록한다', async () => {
					// Act
					await addTransaction({
						packageName: 'ios.KBPay',
						text: '\nKB국민카드0089 승인\n오*미\n35,100원 10/12\nSK텔레콤-자동납부 '
					});

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0])
						.toMatchObject({ amount: -35100, payee: 'SK텔레콤-자동납부', accountId: 'account:CCard:KB카드오은미' });
				});

				// 엉뚱한 계좌에 기록하는 것보다 알림만 띄우는 편이 낫다.
				it('모르는 카드번호는 거래를 만들지 않는다', async () => {
					// Act
					await addTransaction(payBody('9999'));
					await addTransaction(cardBody('7777'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});

				// 마스킹된 번호는 안드로이드 알림 형식이다. iOS 로 오면 특정할 수 없다.
				it('마스킹된 번호는 거래를 만들지 않는다', async () => {
					// Act
					await addTransaction(cardBody('1*8*'));

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});
			});

			// 취소는 거래를 만들지 않는다. 원본을 자동으로 찾아 고치려면 상호·금액·
			// 날짜로 지목해야 하는데, 실측 재생에서 같은 상호의 다른 결제를 집는
			// 경우가 나왔다. 사람이 판단한다.
			it('안드로이드 취소는 거래를 만들지 않는다', async () => {
				// Arrange
				const body = {
					packageName: 'com.kbcard.kbkookmincard',
					text: 'KB국민카드1*8*취소\n김*심\n9,100원 일시불\n10/30 19:16\n메가엠지씨커피\n누적151,820원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			it('ios.KBPay 취소도 거래를 만들지 않는다', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: 'KB국민카드6036취소 김*심님 14,160원 일시불 09/02 16:13 11번가 누적106,670'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			// 2026-12-14 22:00 실측 원문. 취소인데 ⚠️ 'Failed to parse' 가 떴다.
			// 21:59 에 들어온 같은 금액 승인을 후보로 알려야 한다.
			describe('ios.KBPay 한 줄 형식 취소', () => {
				const REAL = '\nKB국민카드0089취소 오*미님 32,600원 일시불 12/14 22:00 쿠팡(쿠페이) 누적993,995원';
				const APPROVED = {
					_id: '2026-12-14:KB카드오은미:aaaa',
					date: '2026-12-14',
					accountId: 'account:CCard:KB카드오은미',
					amount: -32600,
					payee: '쿠팡(쿠페이)'
				};

				beforeEach(() => {
					jest.setSystemTime(new Date('2026-12-14T22:00:20+09:00'));
					transactionService.getAllTransactions.mockResolvedValue([APPROVED]);
				});

				it('⚠️ 대신 취소 후보를 알린다', async () => {
					// Act
					const result = await addTransaction({ packageName: 'ios.KBPay', text: REAL });

					// Assert
					expect(result).toBe(false);
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					const [title, text] = messaging.sendNotification.mock.calls[0];
					expect(title).toBe('🔁 취소 확인 필요');
					expect(text).toContain('KB카드오은미 · 취소 32,600원');
					expect(text).toContain('후보 1건');
					expect(text).toContain('-32,600 → 0');
				});

				it('모르는 카드번호면 후보를 찾지 않는다', async () => {
					// Act
					await addTransaction({ packageName: 'ios.KBPay', text: REAL.replace('0089', '9999') });

					// Assert
					expect(transactionService.getAllTransactions).not.toHaveBeenCalled();
				});
			});

			// 승인은 그대로 음수여야 한다 — 부호 판정이 첫 줄만 본다는 것을 고정한다.
			it('should keep an Android KB card approval negative', async () => {
				// Arrange
				const body = {
					packageName: 'com.kbcard.kbkookmincard',
					text: 'KB국민카드1*8*승인\n김*심\n9,100원 일시불\n10/30 19:16\n메가엠지씨커피\n누적160,920원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({ amount: -9100 });
			});

			// 상호에 '취소' 가 들어가도 부호가 뒤집히면 안 된다 — 첫 줄만 본다.
			it('should not flip the sign when a merchant name contains 취소', async () => {
				// Arrange
				const body = {
					packageName: 'com.kbcard.kbkookmincard',
					text: 'KB국민카드1*8*승인\n김*심\n3,000원 일시불\n10/30 19:16\n취소전문점\n누적160,920원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0])
					.toMatchObject({ amount: -3000, payee: '취소전문점' });
			});

			// 한 줄 형식은 ios.KBPay 로 온다. 앱과 텍스트 형식이 1:1 이 아니라
			// KB 파서 하나가 세 조합을 모두 다룬다.
			it('should parse the single-line KB card format arriving from ios.KBPay', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: 'KB국민카드6036승인 김*심님 14,160원 일시불 09/02 16:13 11번가 누적120,830'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					date: moment('09/02', 'MM/DD').format('YYYY-MM-DD'),
					amount: -14160,
					payee: '11번가',
					accountId: 'account:CCard:KB카드'
				});
			});

			// 상호 위치가 고정되지 않고 공백도 들어간다 — 인덱스 분할로는 잘린다.
			it('should keep spaces inside a KB card merchant name from ios.KBPay', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: 'KB국민카드6036승인 김*심 100,000원 일시불 05/24 14:27 셀렉토커피 동탄 누적1,000원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0])
					.toMatchObject({ amount: -100000, payee: '셀렉토커피 동탄' });
			});

			// NH 에서 '총누적' 으로 실측됐다. KB 도 같은 형식군이라 함께 받는다.
			it('총누적 접두어가 붙어도 상호만 남긴다', async () => {
				// Act
				await addTransaction({
					packageName: 'ios.KBPay',
					text: 'KB국민카드6036승인 김*심님 14,160원 일시불 09/02 16:13 11번가 총누적120,830원'
				});

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0].payee).toBe('11번가');
			});

			// 전각 공백(U+3000)이 상호에 들어온다. 공백 전체를 정규화하면 뭉개진다.
			it('should preserve an ideographic space in a KB card merchant name', async () => {
				// Arrange
				const body = {
					packageName: 'com.kbcard.kbkookmincard',
					text: 'KB국민카드1*8*승인\n김*심\n62,773원 일시불\n01/21 18:43\n（유）　아웃백\n누적144,053원'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0].payee).toBe('（유）　아웃백');
			});

			// 할부 표기가 없어도(또는 개월수여도) 날짜를 기준으로 맞춰야 한다.
			it('should parse a KB Pay message without an installment token', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: 'KB국민카드6036승인 김*심님 5,000원 09/02 16:13 편의점 누적120,830'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0])
					.toMatchObject({ amount: -5000, payee: '편의점' });
			});

			// 2026-09-23 10:21 실측 원문. 카드번호와 '승인' 사이에 공백이 있고
			// 시각이 없다. 둘 다 필수로 보던 동안 no-transaction 으로 떨어졌다.
			it('should parse a KB card approval with a space and no time', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					title: 'KBPay',
					text: '\nKB국민카드8031 승인\n김*심\n25,790원 09/22\n삼천리(주) '
				};
				const expectedDate = moment('09/22', 'MM/DD').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					date: expectedDate,
					amount: -25790,
					payee: '삼천리(주)',
					accountId: 'account:CCard:KB카드'
				});
			});

			// 시각을 선택으로 둔 뒤에도 상호 앞에 붙어서는 안 된다.
			it('should not take the time as part of the merchant name', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: 'KB국민카드6036승인 김*심님 14,160원 일시불 09/02 16:13 11번가 누적120,830'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0].payee).toBe('11번가');
			});

			// 공백이 붙은 형식도 취소는 거래를 만들지 않는다.
			it('should not record a spaced KB card cancellation', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: '\nKB국민카드8031 취소\n김*심\n25,790원 09/22\n삼천리(주) '
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			// iOS KB Pay 는 한 줄 공백 구분이고 앞에 \n, 뒤에 공백이 붙는다.
			// 안드로이드 KB국민카드 알림과 같은 카드라 KB카드로 기록한다.
			it('should correctly parse an iOS KB Pay (ios.KBPay) notification', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: '\n[KB Pay 사용 알림] 신용 6036 09/02 16:13 14,160원 11번가 승인 '
				};

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: moment('09/02', 'MM/DD').format('YYYY-MM-DD'),
					amount: -14160,
					payee: '11번가',
					accountId: 'account:CCard:KB카드'
				});
			});

			// 상호에 공백이 들어간다 — 인덱스 분할로는 잘린다.
			it('should keep spaces inside a KB Pay merchant name', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: '\n[KB Pay 사용 알림] 체크 8031 03/31 14:38 11,500원 텐퍼센트 레이크 승인 '
				};

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({ amount: -11500, payee: '텐퍼센트 레이크' });
			});

			// 취소가 지출로 기록되면 안 된다.
			it('should not record a transaction for a KB Pay cancellation', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: '\n[KB Pay 사용 알림] 신용 6036 09/02 16:13 14,160원 11번가 취소 '
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			// 결제일 안내처럼 거래가 아닌 알림도 잡되 거래는 만들지 않는다.
			// 매처를 좁히면 이런 메시지가 'Failed to find parser' 로 빠진다.
			it('should not record a transaction for a KB Pay non-purchase notice', async () => {
				// Arrange
				const body = {
					packageName: 'ios.KBPay',
					text: '\n[KB Pay] 9월 결제예정금액은 1,234,000원입니다'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			// [Web발신] NH카드6*4*승인 / 김*심 / 52,000원 / 08/28 14:16 / 최선도
			// SC은행BC·우리·현대카드와 같은 6줄 SMS 형식이다. 즉시 인출되는
			// 체크카드라 급여계좌(Bank)로 기록한다.
			it('should correctly parse an NH card (NH카드) SMS notification', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					text: '[Web발신]\nNH카드6*4*승인\n김*심\n52,000원\n08/28 14:16\n최선도'
				};
				const expectedDate = moment('08/28', 'MM/DD').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					amount: -52000,
					payee: '최선도',
					accountId: 'account:Bank:급여계좌'
				});
			});

			// 카드번호 마스킹은 자리마다 다르다 — 숫자만인 경우도 받아야 한다.
			it('should parse an NH card SMS with a different card-number mask', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					text: '[Web발신]\nNH카드1234승인\n김*심\n7,900원\n01/03 09:05\n스타벅스'
				};

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: moment('01/03', 'MM/DD').format('YYYY-MM-DD'),
					amount: -7900,
					payee: '스타벅스'
				});
			});

			// 승인취소는 맨 앞 파서가 먼저 잡아 빈 결과를 낸다 — 거래를 만들지 않는다.
			it('should not record a transaction for an NH card cancellation', async () => {
				// Arrange
				const body = {
					packageName: 'com.google.android.apps.messaging',
					text: '[Web발신]\nNH카드6*4*승인취소\n김*심\n52,000원\n08/28 14:16\n최선도'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			it('should correctly parse a Robinhood (com.robinhood.money) notification', async () => {
				// Arrange
				const body = {
					packageName: 'com.robinhood.money',
					title: 'Metromile',
					text: '$140.78 (+422 Points)'
				};
				const expectedDate = moment().tz('Asia/Seoul').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					amount: -140.78,
					payee: 'Metromile',
					accountId: 'account:Bank:BoA'
				});
			});

			it('should do nothing parse a Robinhood (com.robinhood.money) for Upcoming payment messages', async () => {
				// Arrange
				const body = {
					packageName: 'com.robinhood.money',
					title: 'Upcoming payment',
					text: '$3000'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(transactionService.addTransaction).not.toHaveBeenCalled();
			});

			// 한국 오전 결제는 미국 서부 날짜로 아직 전날이다. Amex 처럼 서울 날짜로 기록한다.
			it('Robinhood 는 서울 날짜로 기록한다 (한국 12/06 오전 = 미국 서부 12/05 오후)', async () => {
				// Arrange
				jest.setSystemTime(new Date('2026-12-06T09:30:00+09:00'));

				// Act
				await addTransaction({ packageName: 'com.robinhood.money', title: 'Metromile', text: '$140.78 (+422 Points)' });
				await addTransaction({ packageName: 'ios.Banking', title: 'Banking', text: 'Aliexpress\n$9.85 (+30 Points)' });

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({ date: '2026-12-06', payee: 'Metromile' });
				expect(transactionService.addTransaction.mock.calls[1][0]).toMatchObject({ date: '2026-12-06', payee: 'Aliexpress' });
			});

			describe('iOS Robinhood', () => {
				it('실제 문구를 BoA 계좌로 기록한다', async () => {
					// Arrange
					// 실측 본문이다. 안드로이드가 title 에 주던 상호가 iOS 에서는 본문
					// 첫 줄로 내려온다. title 은 앱 이름 'Banking' 으로 고정이다.
					const body = {
						packageName: 'ios.Banking',
						title: 'Banking',
						text: 'Aliexpress\n$9.85 (+30 Points)'
					};
					const expectedDate = moment().tz('Asia/Seoul').format('YYYY-MM-DD');

					// Act
					await addTransaction(body);

					// Assert
					const transactionArg = transactionService.addTransaction.mock.calls[0][0];
					expect(transactionArg).toMatchObject({
						date: expectedDate,
						amount: -9.85,
						payee: 'Aliexpress',
						accountId: 'account:Bank:BoA'
					});
				});

				it('적립 포인트를 금액으로 읽지 않는다', async () => {
					// Arrange
					// '(+30 Points)' 의 30 이 금액으로 잡히면 지출이 통째로 틀어진다.
					const body = {
						packageName: 'ios.Banking',
						title: 'Banking',
						text: 'Costco\n$1,234.56 (+3700 Points)'
					};

					// Act
					await addTransaction(body);

					// Assert
					const transactionArg = transactionService.addTransaction.mock.calls[0][0];
					expect(transactionArg).toMatchObject({
						amount: -1234.56,
						payee: 'Costco'
					});
				});

				// 안드로이드에서 title 로 걸러내던 문구들이 iOS 에서는 첫 줄에 실려 온다.
				// 거르지 않으면 'Upcoming payment' 가 그대로 상호로 기록된다.
				it.each([
					['Upcoming payment'],
					['Refund: Metromile'],
					['Important notice'],
					['Your transfer is complete'],
					['Your withdrawal is complete'],
					['Your monthly interest deposit']
				])('%s 는 거래를 만들지 않는다', async (firstLine) => {
					// Arrange
					const body = {
						packageName: 'ios.Banking',
						title: 'Banking',
						text: `${firstLine}\n$3000`
					};

					// Act
					await addTransaction(body);

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					// 일부러 버린 알림이다. ⚠️ 가 뜨면 진짜 파서 고장과 섞인다.
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});

				it('결제 예정 안내는 조용히 버린다', async () => {
					// Arrange
					// 실측 본문이다. 둘째 줄이 '$' 로 시작하지 않아 형식 검사에도
					// 걸리지만, 그 경로로 가면 ⚠️ 가 뜬다. 제외 목록이 먼저 잡아야 한다.
					const body = {
						packageName: 'ios.Banking',
						title: 'Banking',
						text: 'Upcoming payment\nYour upcoming payment of $400.83 is scheduled for tomorrow.'
					};

					// Act
					await addTransaction(body);

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
					expect(messaging.sendNotification).not.toHaveBeenCalled();
				});

				it('한 줄짜리 안내는 거래를 만들지 않는다', async () => {
					// Arrange
					// 금액은 있지만 '상호\n$금액' 형식이 아닌 알림이다. 첫 줄을 무조건
					// 상호로 쓰면 안내 문구가 그대로 가계부에 상호로 남는다.
					const body = {
						packageName: 'ios.Banking',
						title: 'Banking',
						text: 'Your statement balance of $1,234.56 is due soon'
					};

					// Act
					await addTransaction(body);

					// Assert
					expect(transactionService.addTransaction).not.toHaveBeenCalled();
				});
			});

			it('should correctly parse a US Bank (com.usbank.mobilebanking) notification', async () => {
				// Arrange
				const body = {
					packageName: 'com.usbank.mobilebanking',
					text: 'PURCHASE SKYPASS Visa Signature® Card 2901 SOME MERCHANT $12.34.'
				};
				const expectedDate = moment().tz('America/Los_Angeles').format('YYYY-MM-DD');

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					date: expectedDate,
					amount: -12.34,
					payee: 'SOME MERCHANT',
					accountId: 'account:Bank:BoA'
				});
			});
		});

		describe('Category Finding Logic', () => {
			it('should find category from existing transactions', async () => {
				// Arrange
				const existingTransaction = {
					payee: '스타벅스',
					category: '식비',
					subcategory: '카페'
				};
				transactionService.getAllTransactions.mockResolvedValue([existingTransaction]);
				const body = {
					packageName: 'com.usbank.mobilebanking',
					text: 'PURCHASE SKYPASS Visa Signature® Card 2901 스타벅스 $44.84.'
				};

				// Act
				await addTransaction(body);

				// Assert
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					payee: '스타벅스',
					category: '식비',
					subcategory: '카페'
				});
				// Gemini API는 호출되지 않아야 함
				expect(mockGetGenerativeModel).not.toHaveBeenCalled();
			});

			// NH 는 'aliexpress', Amex 는 'ALIEXPRESS' 로 와서 같은 가맹점이 따로 쌓였다.
			it('대소문자·공백만 다른 기존 가맹점에 맞추고, 사용자가 고친 표기를 쓴다', async () => {
				// Arrange: 'ALIEXPRESS' 가 더 많지만, 사용자가 'aliexpress' 를 'Aliexpress' 로 고친 이력이 있다.
				transactionService.getAllTransactions.mockResolvedValue([
					{ payee: 'ALIEXPRESS', category: '생활용품비', subcategory: '기타생활비' },
					{ payee: 'ALIEXPRESS', category: '생활용품비', subcategory: '기타생활비' },
					{ payee: 'ALIEXPRESS', category: '분류없음' },
					{ payee: 'Aliexpress', originalPayee: 'aliexpress', category: '생활용품비', subcategory: '기타생활비' }
				]);

				// Act
				await addTransaction({
					packageName: 'ios.Amex',
					title: 'Amex',
					text: 'You have a $12.00 charge on your American Express Card ending in 91000 at  ALIEXPRESS .'
				});

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					payee: 'Aliexpress',
					category: '생활용품비',
					subcategory: '기타생활비'
				});
				expect(mockGetGenerativeModel).not.toHaveBeenCalled();
			});

			it('고친 이력이 없으면 가장 많이 쓰인 표기를 쓴다', async () => {
				// Arrange
				transactionService.getAllTransactions.mockResolvedValue([
					{ payee: 'Traders Dongtan Br', category: '식비' },
					{ payee: 'Traders Dongtan Br', category: '식비' },
					{ payee: 'TRADERS DONGTAN BR', category: '식비' }
				]);

				// Act
				await addTransaction({
					packageName: 'ios.Amex',
					title: 'Amex',
					text: 'You have a $5.00 charge on your American Express Card ending in 91000 at traders dongtan br.'
				});

				// Assert
				expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
					payee: 'Traders Dongtan Br',
					originalPayee: 'traders dongtan br',
					category: '식비'
				});
			});

			// Amex 는 한국 가맹점을 로마자 음차로 보낸다. 처음 보는 로마자 상호면 한글로 바꾼다.
			describe('로마자 한국 상호', () => {
				const amex = (merchant) => ({
					packageName: 'ios.Amex',
					title: 'Amex',
					text: `You have a $18.19 charge on your American Express Card ending in 91000 at ${merchant}.`
				});

				it('한글로 바꾸고 원래 표기를 남긴 뒤 분류를 묻는다', async () => {
					// Arrange: 첫 호출은 한글 이름, 둘째 호출은 분류
					transactionService.getAllTransactions.mockResolvedValue([]);
					mockSendMessage
						.mockResolvedValueOnce({ response: { text: () => '{"korean": "더제이메이크스 주식회사"}' } })
						.mockResolvedValueOnce({ response: { text: () => '식비:외식' } });

					// Act
					await addTransaction(amex('DEOJEIMAKES JUSIKHOESA'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						payee: '더제이메이크스 주식회사',
						originalPayee: 'DEOJEIMAKES JUSIKHOESA',
						category: '식비',
						subcategory: '외식'
					});
				});

				it('바꾼 한글 이름의 이력이 있으면 그 이름·분류를 쓰고 원래 표기는 지킨다', async () => {
					// Arrange: 국내 카드로 같은 가게에서 결제한 이력
					transactionService.getAllTransactions.mockResolvedValue([
						{ payee: '정육점', category: '식비', subcategory: '식료품' }
					]);
					mockSendMessage.mockResolvedValueOnce({ response: { text: () => '{"korean": "정육점"}' } });

					// Act
					await addTransaction(amex('JEONGYUKJEOM'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0]).toMatchObject({
						payee: '정육점',
						originalPayee: 'JEONGYUKJEOM',
						category: '식비',
						subcategory: '식료품'
					});
					expect(mockSendMessage).toHaveBeenCalledTimes(1); // 분류는 이력에서 — Gemini 에 묻지 않는다
				});

				it('원래 영어인 상호(null)는 그대로 둔다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);
					mockSendMessage
						.mockResolvedValueOnce({ response: { text: () => '{"korean": null}' } })
						.mockResolvedValueOnce({ response: { text: () => '생활용품비' } });

					// Act
					await addTransaction(amex('WAL-MART.COM'));

					// Assert
					const tx = transactionService.addTransaction.mock.calls[0][0];
					expect(tx.payee).toBe('WAL-MART.COM');
					expect(tx.originalPayee).toBeUndefined();
				});

				it('JSON 이 아니거나 한글이 없는 답이면 바꾸지 않는다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);
					mockSendMessage
						.mockResolvedValueOnce({ response: { text: () => 'Sure! The name is Deojeimakes' } })
						.mockResolvedValueOnce({ response: { text: () => '식비' } });

					// Act
					await addTransaction(amex('DEOJEIMAKES'));

					// Assert
					expect(transactionService.addTransaction.mock.calls[0][0].payee).toBe('DEOJEIMAKES');
				});

				it('한글 상호는 묻지 않는다', async () => {
					// Arrange
					transactionService.getAllTransactions.mockResolvedValue([]);
					mockSendMessage.mockResolvedValueOnce({ response: { text: () => '식비' } });

					// Act
					await addTransaction({ packageName: 'ios.NHPay', text: 'NH카드6*4*승인\n김*심\n12,000원 일시불\n11/02 12:00\n새로운식당' });

					// Assert
					expect(mockSendMessage).toHaveBeenCalledTimes(1); // 분류만
					expect(transactionService.addTransaction.mock.calls[0][0].payee).toBe('새로운식당');
				});
			});

			it('should call Gemini to find category if no existing transaction is found', async () => {
				// Arrange
				transactionService.getAllTransactions.mockResolvedValue([]); // 기존 거래 내역 없음
				mockSendMessage.mockResolvedValue({ response: { text: () => '생활용품:잡화' } });
				const body = {
					packageName: 'com.usbank.mobilebanking',
					text: 'PURCHASE SKYPASS Visa Signature® Card 2901 Lemonade $44.84.'
				};

				// Act
				await addTransaction(body);

				// Assert
				expect(mockGetGenerativeModel).toHaveBeenCalled();
				expect(mockSendMessage).toHaveBeenCalledWith('What is the best expense category for Lemonade?');
				
				const transactionArg = transactionService.addTransaction.mock.calls[0][0];
				expect(transactionArg).toMatchObject({
					payee: 'Lemonade',
					category: '생활용품',
					subcategory: '잡화'
				});
			});
		});

		// 2026-12-20 실측. 롯데카드 앱의 급여 입금 안내는 카드 거래가 아니다.
		it('롯데카드 급여 입금 안내는 푸시 없이 버린다', async () => {
			const body = {
				packageName: 'ios.lottecard',
				title: 'LotteCard',
				text: '이번 달 급여 입금완료\n입금액은 4,239,770원 입니다.\r\n이번 달 수입 확인하기'
			};

			const result = await addTransaction(body);

			expect(result).toBe(false);
			expect(transactionService.addTransaction).not.toHaveBeenCalled();
			expect(messaging.sendNotification).not.toHaveBeenCalled();
		});

		// 2026-12-18 실측. 파서가 없고 금액도 없는 안내문은 ⚠️ 없이 버린다.
		it('파서가 없어도 금액 없는 안내문은 푸시 없이 버린다', async () => {
			const body = {
				packageName: 'ios.KakaoTalk.SamsungCard',
				title: 'SansungCard',
				text: '삼성카드\n[삼성카드] 포인트 소멸 예정 안내\n\n김*심회원님께서 보유하신 포인트가 아래와 같이 소멸될 예정임을 알려 드립니다.\n\n■ 유효기간 만료월 및 소멸 예정 포인트\n2027년 5월: 보너스포인트 3P\n \n\n■ 포인트 조회 바로가기\nhttp://q.samsungcard.com/point\n\n* 신용/체크카드 회원약관, 포인트 이용기준 등에 의거하여 보유 포인트 소멸'
			};

			const result = await addTransaction(body);

			expect(result).toBe(false);
			expect(transactionService.addTransaction).not.toHaveBeenCalled();
			expect(messaging.sendNotification).not.toHaveBeenCalled();
		});

		it('should return false and send a failure notification if parsing fails', async () => {
			// Arrange
			const body = {
				packageName: 'some.app',
				text: 'This is an unparseable message 12,000원'
			};

			// Act
			const result = await addTransaction(body);

			// Assert
			expect(result).toBe(false);
			expect(transactionService.addTransaction).not.toHaveBeenCalled();
			expect(messaging.sendNotification).toHaveBeenCalledWith('⚠️ Transaction', 'Failed to find parser', 'receipt');
		});
	});
});
