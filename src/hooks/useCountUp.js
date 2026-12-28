import { useEffect, useRef, useState } from 'react';

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

// 숫자가 바뀌면 이전 값에서 새 값까지 굴러가듯 바꿔 보여준다.
// 데이터가 늦게 와서 0 → 실제 값으로 바뀌는 것도 굴린다. 움직임 줄이기 설정이면 바로 바꾼다.
export default function useCountUp (value, duration = 700) {
	// 처음 그릴 때는 굴리지 않는다(다른 화면에 다녀올 때마다 0부터 굴러가면 번잡하다).
	const [shown, setShown] = useState(() => Number(value) || 0);
	const fromRef = useRef(Number(value) || 0);
	const shownRef = useRef(Number(value) || 0);

	useEffect(() => {
		const target = Number(value) || 0;
		const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		if (reduce || typeof requestAnimationFrame === 'undefined') {
			shownRef.current = target;
			fromRef.current = target;
			setShown(target);
			return undefined;
		}
		const from = fromRef.current;
		if (from === target) {
			setShown(target);
			return undefined;
		}
		const start = performance.now();
		let frame;
		const tick = (now) => {
			const t = Math.min(1, (now - start) / duration);
			const v = from + (target - from) * easeOutCubic(t);
			shownRef.current = v;
			setShown(v);
			if (t < 1) frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => {
			cancelAnimationFrame(frame);
			// 중간에 값이 또 바뀌면 지금 보이는 값에서 이어 간다
			fromRef.current = shownRef.current;
		};
	}, [value, duration]);

	return shown;
}
