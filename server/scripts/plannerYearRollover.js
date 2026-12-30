// 생애설계 플래너 시트(Normal) 새해 전환.
//
// 첫해 열(B)을 지우고 다음 해(C)를 첫해로 당긴다. 손으로 하면 놓치기 쉬운
// 것들을 순서대로 처리한다.
//
//   1. 백업 — Normal 시트를 '<지난해>' 이름으로 복제 (2018~2025 시트와 같은 관례)
//            + server/tools/backup/ 에 JSON 으로 수식·값 저장
//   2. C열(1~86행) 중 B열을 참조하는 셀만 값으로 굳힌다.
//      같은 열만 참조하는 수식(자산 합계·수입·지출·세금 등)은 수식으로 둔다 —
//      굳히면 동기화로 잔고가 바뀌어도 첫해 합계가 따라오지 않는다.
//   3. B1:B86 삭제, 왼쪽으로 당김. 87행 이하 B열은 가정값 라벨이라 건드리지 않는다.
//   4. 다른 시트에서 Normal!B(1~86행)를 가리키던 수식은 시트마다 뜻이 달라 나눠 처리한다
//      (CROSS_SHEET_MODE). 둘 다 그냥 두면 B열 삭제로 #REF! 가 된다.
//        restore — '첫해' 를 가리키는 수식. 삭제 후 같은 글자로 되살려 새 첫해를 보게 한다.
//                  (수익률계산 C11 '=Normal!B70' — 연금 계좌 현재 잔고)
//        freeze  — '그 연도' 를 가리키는 수식. 삭제 전에 값으로 굳혀 지난해 기록을 남긴다.
//                  (공무원연금계산 4행 연봉 — 연도별 연봉 이력이 연금 계산에 쓰인다.
//                   '=Normal!B4' 를 되살리면 다음 해 연봉으로 바뀌어 버린다)
//      목록에 없는 시트에서 Normal!B 를 참조하면 멈춘다 — 어느 쪽인지 사람이 정해야 한다.
//   5. 검증 — B1 이 다음 해인지, 새로 생긴 수식 에러가 없는지.
//
// 끝나면 앱에서 플래너 동기화를 한 번 돌려 B열 잔고를 실제 값으로 채운다.
//
// 항상 운영 시트(.env.production)를 대상으로 한다. 실행 전 백업은
// server/tools/backup/ 에 쓴다 — 시트 데이터라 git 에 올리지 않는다.
//
// Usage:
//   npm run planner:rollover                 # dry-run: 무엇을 할지 출력만
//   npm run planner:rollover -- --apply      # 실제 전환
//   --force : 서울 기준 올해가 아직 B1 연도여도 진행 (테스트용, 쓰지 말 것)
const fs = require('fs');
const path = require('path');
const moment = require('moment-timezone');

const APPLY = process.argv.includes('--apply');
const FORCE = process.argv.includes('--force');

const SHEET_TITLE = 'Normal';
const LAST_YEAR_ROW = 86;   // B1:B86 이 연도 데이터. 88행부터 A=가정값, B=라벨
const SCAN_RANGE = 'A1:AV130';
const SCAN_ROWS = 130;

// 같은 시트 안에서 B열을 가리키는 참조 (B5, $B$5, B$1, B77:B82 의 양끝 포함).
// 앞에 글자가 붙은 함수명·다른 열(AB5)·시트 참조(X!B5)는 제외한다.
const SAME_SHEET_B_REF = /(?<![A-Za-z0-9_!'$.])\$?B\$?(\d+)(?!\d)/g;
// 다른 시트에서 Normal!B 를 가리키는 참조.
const NORMAL_B_REF = /(?:'Normal'|Normal)!\$?B\$?(\d+)(?!\d)/g;

// 다른 시트가 Normal!B 를 참조할 때의 처리 (위 설명 4 참고).
const CROSS_SHEET_MODE = {
	'수익률계산': 'restore',
	'공무원연금계산': 'freeze'
};

const colLetter = (c) => {
	let s = '';
	let n = c + 1;
	while (n) {
		const m = (n - 1) % 26;
		s = String.fromCharCode(65 + m) + s;
		n = Math.floor((n - 1) / 26);
	}
	return s;
};

const refRows = (formula, re) => [...formula.matchAll(re)].map((m) => Number(m[1]));

// 같은 시트 참조만 보려면 다른 시트 참조('기타 데이터'!$A$3:$B$33)와 문자열을
// 먼저 지운다. 안 그러면 범위 끝의 $B$33 을 Normal 의 B열로 오인한다.
const OTHER_SHEET_REF = /(?:'[^']+'|[\w가-힣]+)!\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?/g;
const sameSheetBRows = (formula) =>
	refRows(formula.replace(/"[^"]*"/g, '""').replace(OTHER_SHEET_REF, ''), SAME_SHEET_B_REF);

const errorCells = (sheet, rows, cols) => {
	const out = new Map();
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const cell = sheet.getCell(r, c);
			if (cell.valueType === 'errorValue') {
				out.set(`${colLetter(c)}${r + 1}`, cell.formattedValue || cell.value?.type || 'ERROR');
			}
		}
	}
	return out;
};

const main = async () => {
	// 운영 설정은 실행할 때만 읽는다 — 테스트가 이 파일을 require 해도
	// 운영 .env 가 프로세스에 섞이지 않게.
	require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env.production'), quiet: true });
	process.env.NODE_ENV = process.env.NODE_ENV || 'production';
	const { GoogleSpreadsheet } = require('google-spreadsheet');
	const config = require('../config');

	const doc = new GoogleSpreadsheet(config.googleSpreadsheetDocId);
	await doc.useServiceAccountAuth({
		client_email: config.key.client_email,
		private_key: config.key.private_key
	});
	await doc.loadInfo();

	const sheet = doc.sheetsByTitle[SHEET_TITLE];
	if (!sheet) throw new Error(`'${SHEET_TITLE}' 시트가 없다`);
	const cols = Math.min(sheet.columnCount, 48);
	await sheet.loadCells(SCAN_RANGE);

	// ── 0. 전제 조건 ────────────────────────────────────────────────
	const firstYear = sheet.getCellByA1('B1').value;
	const nextYear = sheet.getCellByA1('C1').value;
	const seoulYear = moment().tz('Asia/Seoul').year();
	console.log(`B1=${firstYear}, C1=${nextYear}, 서울 기준 올해=${seoulYear}`);
	if (typeof firstYear !== 'number' || nextYear !== firstYear + 1) {
		throw new Error('B1/C1 이 연속된 연도가 아니다 — 이미 전환했거나 시트 구조가 바뀌었다');
	}
	if (seoulYear <= firstYear && !FORCE) {
		throw new Error(`아직 ${firstYear}년이다. 새해(${firstYear + 1}) 이후에 실행한다`);
	}

	// ── 1. B열이 지워지면 깨질 참조 조사 ────────────────────────────
	const freeze = [];        // C열: B 참조 → 값으로 굳힘
	const keep = [];          // C열: 같은 열만 참조 → 수식 유지
	const blocking = [];      // C열 이외 Normal 셀이 B1:B86 참조 → 자동 처리 불가
	for (let r = 0; r < SCAN_ROWS; r++) {
		for (let c = 0; c < cols; c++) {
			if (c === 1) continue;
			const cell = sheet.getCell(r, c);
			const f = cell.formula;
			if (!f) continue;
			const bRows = sameSheetBRows(f).filter((n) => n <= LAST_YEAR_ROW);
			if (c === 2 && r < LAST_YEAR_ROW) {
				if (bRows.length) {
					if (cell.valueType === 'errorValue') {
						throw new Error(`C${r + 1} 값이 에러라 굳힐 수 없다: ${cell.formattedValue}`);
					}
					freeze.push({ a1: `C${r + 1}`, formula: f, value: cell.value });
				} else {
					keep.push(`C${r + 1}`);
				}
			} else if (bRows.length) {
				blocking.push(`${colLetter(c)}${r + 1}: ${f.slice(0, 120)}`);
			}
		}
	}

	// 다른 시트(연도 보관본 제외)에서 Normal!B 참조
	const crossFix = [];      // restore
	const crossFreeze = [];   // freeze
	const otherSheets = doc.sheetsByIndex.filter((s) => s.title !== SHEET_TITLE && !/^\d{4}/.test(s.title));
	for (const other of otherSheets) {
		await other.loadCells();
		for (let r = 0; r < other.rowCount; r++) {
			for (let c = 0; c < other.columnCount; c++) {
				const f = other.getCell(r, c).formula;
				if (!f || !/Normal!/.test(f)) continue;
				if (!refRows(f, NORMAL_B_REF).some((n) => n <= LAST_YEAR_ROW)) continue;
				const cell = other.getCell(r, c);
				const item = { sheet: other, title: other.title, r, c, formula: f, value: cell.value };
				const mode = CROSS_SHEET_MODE[other.title];
				if (mode === 'restore') {
					crossFix.push(item);
				} else if (mode === 'freeze') {
					if (cell.valueType === 'errorValue') {
						throw new Error(`${other.title}!${colLetter(c)}${r + 1} 값이 에러라 굳힐 수 없다`);
					}
					crossFreeze.push(item);
				} else {
					blocking.push(`${other.title}!${colLetter(c)}${r + 1}: ${f.slice(0, 120)} (CROSS_SHEET_MODE 에 시트 추가 필요)`);
				}
			}
		}
	}

	console.log(`\nC열 값으로 굳힘 ${freeze.length}개: ${freeze.map((x) => x.a1).join(', ')}`);
	console.log(`C열 수식 유지 ${keep.length}개: ${keep.join(', ')}`);
	const describe = (x) => `${x.title}!${colLetter(x.c)}${x.r + 1} ${x.formula}`;
	console.log(`다른 시트 수식 복원 ${crossFix.length}개: ${crossFix.map(describe).join(', ') || '없음'}`);
	console.log(`다른 시트 값으로 굳힘 ${crossFreeze.length}개: ${crossFreeze.map((x) => `${describe(x)} → ${x.value}`).join(', ') || '없음'}`);

	// 공무원연금계산 연봉 행: 새 첫해 이후 연도는 Normal 을 계속 따라가는지 보여 준다
	// (Sheets 가 열 삭제에 맞춰 Normal!C4 → Normal!B4 로 자동 조정한다).
	const pension = doc.sheetsByTitle['공무원연금계산'];
	if (pension) {
		const tracked = [];
		for (let c = 0; c < pension.columnCount; c++) {
			const f = pension.getCell(3, c).formula;
			if (f && /Normal!/.test(f)) tracked.push(`${pension.getCell(1, c).value}=${f}`);
		}
		console.log(`공무원연금계산 연봉(4행) Normal 연동: ${tracked.slice(0, 3).join(', ')}${tracked.length > 3 ? ` 외 ${tracked.length - 3}개` : ''}`);
	}
	if (blocking.length) {
		console.log('\n⛔ B1:B86 을 참조하는 셀이 C열 밖(또는 처리 방법이 정해지지 않은 시트)에 있다. 먼저 고쳐야 한다:');
		blocking.forEach((b) => console.log('  ' + b));
		throw new Error('blocking references');
	}

	const errorsBefore = errorCells(sheet, SCAN_ROWS, cols);
	console.log(`현재 Normal 수식 에러 ${errorsBefore.size}개${errorsBefore.size ? ': ' + [...errorsBefore.keys()].join(', ') : ''}`);

	if (!APPLY) {
		console.log('\n(dry-run) 바꾼 것 없음. 실제 전환은 --apply');
		return;
	}

	// ── 2. 백업 ─────────────────────────────────────────────────────
	const stamp = moment().tz('Asia/Seoul').format('YYYYMMDD-HHmmss');
	const backupDir = path.resolve(__dirname, '..', 'tools', 'backup');
	fs.mkdirSync(backupDir, { recursive: true });
	const dump = [];
	for (let r = 0; r < SCAN_ROWS; r++) {
		for (let c = 0; c < cols; c++) {
			const cell = sheet.getCell(r, c);
			if (cell.formula || cell.value !== null) {
				dump.push({ a1: `${colLetter(c)}${r + 1}`, formula: cell.formula || null, value: cell.valueType === 'errorValue' ? null : cell.value });
			}
		}
	}
	const backupFile = path.join(backupDir, `plannerRollover-${firstYear}-${stamp}.json`);
	fs.writeFileSync(backupFile, JSON.stringify({ firstYear, cells: dump, crossFix: [...crossFix, ...crossFreeze].map(({ title, r, c, formula, value }) => ({ title, a1: `${colLetter(c)}${r + 1}`, formula, value })) }, null, 1));
	console.log(`\n백업 JSON: ${backupFile}`);

	const archiveTitle = doc.sheetsByTitle[String(firstYear)] ? `${firstYear} 백업 ${stamp}` : String(firstYear);
	await sheet.duplicate({ title: archiveTitle, index: doc.sheetCount }); // 맨 뒤에 둔다 — 서버는 첫 시트(index 0)를 플래너로 쓴다
	console.log(`백업 시트: '${archiveTitle}'`);

	// ── 3. C열 B참조 셀 값으로 굳히기 ───────────────────────────────
	for (const x of freeze) {
		sheet.getCellByA1(x.a1).value = x.value;
	}
	await sheet.saveUpdatedCells();
	console.log(`C열 ${freeze.length}개 값으로 굳힘`);

	// 다른 시트의 '그 연도' 참조(연봉 이력 등)도 삭제 전에 값으로 굳힌다.
	for (const x of crossFreeze) {
		x.sheet.getCell(x.r, x.c).value = x.value;
	}
	for (const s of new Set(crossFreeze.map((x) => x.sheet))) {
		await s.saveUpdatedCells();
	}
	if (crossFreeze.length) console.log(`다른 시트 ${crossFreeze.length}개 값으로 굳힘`);

	// ── 4. B1:B86 삭제, 왼쪽으로 당김 ───────────────────────────────
	await doc._makeBatchUpdateRequest([{
		deleteRange: {
			range: {
				sheetId: sheet.sheetId,
				startRowIndex: 0,
				endRowIndex: LAST_YEAR_ROW,
				startColumnIndex: 1,
				endColumnIndex: 2
			},
			shiftDimension: 'COLUMNS'
		}
	}]);
	console.log(`B1:B${LAST_YEAR_ROW} 삭제 (왼쪽으로 당김)`);

	// ── 5. 다른 시트의 Normal!B 참조 복원 ───────────────────────────
	for (const x of crossFix) {
		await x.sheet.loadCells({ startRowIndex: x.r, endRowIndex: x.r + 1, startColumnIndex: x.c, endColumnIndex: x.c + 1 });
		x.sheet.getCell(x.r, x.c).formula = x.formula;
	}
	for (const s of new Set(crossFix.map((x) => x.sheet))) {
		await s.saveUpdatedCells();
	}
	if (crossFix.length) console.log(`다른 시트 수식 ${crossFix.length}개 복원`);

	// ── 6. 검증 ─────────────────────────────────────────────────────
	sheet.resetLocalCache(true);
	await sheet.loadCells(SCAN_RANGE);
	const newFirst = sheet.getCellByA1('B1').value;
	const errorsAfter = errorCells(sheet, SCAN_ROWS, cols);
	const newErrors = [...errorsAfter.entries()].filter(([a1]) => !errorsBefore.has(a1));
	const crossErrors = [];
	for (const x of crossFix) {
		x.sheet.resetLocalCache(true);
		await x.sheet.loadCells({ startRowIndex: x.r, endRowIndex: x.r + 1, startColumnIndex: x.c, endColumnIndex: x.c + 1 });
		const cell = x.sheet.getCell(x.r, x.c);
		if (cell.valueType === 'errorValue') crossErrors.push(`${x.title}!${colLetter(x.c)}${x.r + 1}`);
	}

	console.log(`\n검증: B1=${newFirst} (기대 ${firstYear + 1}), 새 수식 에러 ${newErrors.length}개, 다른 시트 에러 ${crossErrors.length}개`);
	newErrors.forEach(([a1, v]) => console.log(`  ⚠️ ${a1} ${v}`));
	crossErrors.forEach((a1) => console.log(`  ⚠️ ${a1}`));
	if (newFirst !== firstYear + 1 || newErrors.length || crossErrors.length) {
		console.log(`\n❌ 확인 필요. 되돌리려면 '${archiveTitle}' 시트 또는 ${backupFile} 를 쓴다`);
		process.exitCode = 1;
		return;
	}
	console.log('\n✅ 전환 완료. 앱에서 플래너 동기화를 실행해 B열 잔고를 채운다');
};

if (require.main === module) {
	main().catch((err) => {
		console.error('실패:', err.message);
		process.exitCode = 1;
	});
}

module.exports = { sameSheetBRows, normalBRows: (f) => refRows(f, NORMAL_B_REF), colLetter };
