import { useEffect, useRef, useState } from 'react';

export const PULL_THRESHOLD = 64; // 이만큼 당기고 놓으면 새로고침
const PULL_MAX = 110;
const RESIST = 0.5; // 손가락 이동의 절반만 따라온다(고무줄 느낌)

// 화면 맨 위에서 아래로 당겨 새로고침(iOS 식). 터치 기기에서만 동작한다.
// 당기는 동안은 브라우저 자체 튕김을 막고 pull(px)을 돌려준다.
// 탭 바처럼 data-no-ptr 가 붙은 곳, 모달이 열려 본문 스크롤이 잠긴 동안은 무시한다.
export default function usePullToRefresh (onRefresh, enabled = true) {
	const [pull, setPull] = useState(0);
	const [refreshing, setRefreshing] = useState(false);
	const state = useRef({ startY: null, pull: 0, busy: false });
	const onRefreshRef = useRef(onRefresh);
	onRefreshRef.current = onRefresh;

	useEffect(() => {
		if (!enabled) return undefined;
		const s = state.current;

		const onStart = (e) => {
			if (s.busy || e.touches.length !== 1) return;
			if (window.scrollY > 0) return;
			if (e.target.closest?.('[data-no-ptr]')) return;
			if (document.body.style.overflow === 'hidden') return;
			s.startY = e.touches[0].clientY;
			s.pull = 0;
		};
		const onMove = (e) => {
			if (s.startY === null) return;
			const dy = e.touches[0].clientY - s.startY;
			if (dy <= 0 || window.scrollY > 0) {
				if (s.pull) {
					s.pull = 0;
					setPull(0);
				}
				if (dy < 0) s.startY = null; // 위로 밀면 그냥 스크롤
				return;
			}
			if (e.cancelable) e.preventDefault();
			s.pull = Math.min(PULL_MAX, dy * RESIST);
			setPull(s.pull);
		};
		const onEnd = async () => {
			if (s.startY === null) return;
			s.startY = null;
			if (s.pull < PULL_THRESHOLD) {
				s.pull = 0;
				setPull(0);
				return;
			}
			s.busy = true;
			setRefreshing(true);
			setPull(PULL_THRESHOLD);
			try {
				await onRefreshRef.current?.();
			} finally {
				s.busy = false;
				s.pull = 0;
				setRefreshing(false);
				setPull(0);
			}
		};

		window.addEventListener('touchstart', onStart, { passive: true });
		window.addEventListener('touchmove', onMove, { passive: false });
		window.addEventListener('touchend', onEnd);
		window.addEventListener('touchcancel', onEnd);
		return () => {
			window.removeEventListener('touchstart', onStart);
			window.removeEventListener('touchmove', onMove);
			window.removeEventListener('touchend', onEnd);
			window.removeEventListener('touchcancel', onEnd);
		};
	}, [enabled]);

	return { pull, refreshing };
}
