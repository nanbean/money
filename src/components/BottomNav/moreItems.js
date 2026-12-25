import CreditCardOutlinedIcon from '@mui/icons-material/CreditCardOutlined';
import AccountBalanceOutlinedIcon from '@mui/icons-material/AccountBalanceOutlined';
import OutlinedFlagIcon from '@mui/icons-material/OutlinedFlag';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import SearchOutlinedIcon from '@mui/icons-material/SearchOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';

import { BANK_TYPE, INVEST_TYPE } from '../../constants';

// 모바일 하단 탭에 자리가 없는 메뉴. "더보기" 탭(/more) 화면에 묶음별로 보인다.
export const MORE_GROUPS = [
	{
		title: '자산',
		items: [
			{ path: '/accounts', en: 'Accounts', ko: '계좌', Icon: CreditCardOutlinedIcon },
			{ path: '/networth', en: 'Net worth', ko: '순자산', Icon: AccountBalanceOutlinedIcon },
			{ path: '/lifetimeplanner', en: 'Lifetime', ko: '평생계획', Icon: OutlinedFlagIcon }
		]
	},
	{
		title: '투자',
		items: [
			{ path: '/thesis', en: 'Thesis', ko: '투자가설', Icon: LightbulbOutlinedIcon }
		]
	},
	{
		title: '도구',
		items: [
			{ path: '/search', en: 'Search', ko: '검색', Icon: SearchOutlinedIcon },
			{ path: '/setting', en: 'Settings', ko: '설정', Icon: SettingsOutlinedIcon }
		]
	}
];

export const MORE_PATH = '/more';

// iOS "더보기" 탭처럼, 더보기에서 들어간 화면(계좌에서 들어간 개별 계좌 포함)에 있는 동안은
// 하단 탭이 더보기를 선택된 상태로 보여준다.
const MORE_PREFIXES = [
	MORE_PATH,
	...MORE_GROUPS.flatMap(g => g.items.map(i => i.path)),
	...[...BANK_TYPE, ...INVEST_TYPE].map(t => `/${encodeURIComponent(t)}`)
];

export const isMorePath = (pathname) => MORE_PREFIXES.some(p => pathname === p || pathname.startsWith(`${p}/`));
