// 콘텐츠 위에 떠 있는 요소(하단 탭, 토스트, 모바일 드로어)에 쓰는 유리 질감.
// iOS Liquid Glass 의 렌즈 굴절은 Safari 가 backdrop-filter 의 SVG 필터를 지원하지 않아
// 흉내 낼 수 없다. 대신 흐림·채도, 빛 반사 테두리, 위쪽 광택, 입체 그림자를 겹친다.
//
// 위쪽 광택은 ::before 로 깐다. 쓰는 쪽은 position 이 static 이 아니어야 하고,
// 자식이 광택 위에 오도록 position: relative 를 주면 된다.

const SPEC = {
	dark: {
		tint: 'rgba(40,40,48,0.55)',
		rim: 'rgba(255,255,255,0.14)',
		topLight: 'rgba(255,255,255,0.22)',
		bottomLight: 'rgba(255,255,255,0.06)',
		sheen: 'rgba(255,255,255,0.10)',
		shadow: '0 10px 32px rgba(0,0,0,0.5), 0 2px 6px rgba(0,0,0,0.3)'
	},
	light: {
		tint: 'rgba(255,255,255,0.58)',
		rim: 'rgba(255,255,255,0.75)',
		topLight: 'rgba(255,255,255,0.95)',
		bottomLight: 'rgba(15,23,42,0.06)',
		sheen: 'rgba(255,255,255,0.55)',
		shadow: '0 10px 32px rgba(15,23,42,0.16), 0 2px 6px rgba(15,23,42,0.08), 0 0 0 0.5px rgba(15,23,42,0.10)'
	}
};

// opaque: 0~1. 글이 많은 면(드로어)은 뒤가 덜 비치게 높인다.
export const glassSx = (T, { radius = 24, opaque = 0, blur = 22 } = {}) => {
	const s = T.dark ? SPEC.dark : SPEC.light;
	const tint = opaque
		? s.tint.replace(/[\d.]+\)$/, a => `${Math.min(0.95, parseFloat(a) + opaque * (1 - parseFloat(a)))})`)
		: s.tint;
	return {
		background: tint,
		backdropFilter: `blur(${blur}px) saturate(190%)`,
		WebkitBackdropFilter: `blur(${blur}px) saturate(190%)`,
		border: `1px solid ${s.rim}`,
		borderRadius: typeof radius === 'number' ? `${radius}px` : radius,
		boxShadow: `${s.shadow}, inset 0 1px 0 ${s.topLight}, inset 0 -1px 0 ${s.bottomLight}`,
		'&::before': {
			content: '""',
			position: 'absolute',
			inset: 0,
			borderRadius: 'inherit',
			background: `linear-gradient(180deg, ${s.sheen} 0%, transparent 42%)`,
			pointerEvents: 'none'
		}
	};
};

// 유리 위에서 선택·누름을 표시하는 렌즈(하단 탭 알약). pressed 면 더 밝고 떠 보인다.
export const lensSx = (T, pressed) => (T.dark
	? {
		background: pressed ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.12)',
		boxShadow: pressed
			? 'inset 0 1px 0 rgba(255,255,255,0.35), inset 0 0 0 1px rgba(255,255,255,0.16), 0 4px 14px rgba(0,0,0,0.35)'
			: 'inset 0 1px 0 rgba(255,255,255,0.18), inset 0 0 0 0.5px rgba(255,255,255,0.10)'
	}
	: {
		background: pressed ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.06)',
		boxShadow: pressed
			? 'inset 0 1px 0 rgba(255,255,255,1), inset 0 0 0 1px rgba(255,255,255,0.9), 0 4px 14px rgba(15,23,42,0.16)'
			: 'inset 0 1px 0 rgba(255,255,255,0.6), inset 0 0 0 0.5px rgba(15,23,42,0.06)'
	});
