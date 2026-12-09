interface Star {
  x: number;
  y: number;
  r: number;
  base: number;
  phase: number;
  speed: number;
}

interface ShootingStar {
  x: number;
  y: number;
  vx: number;
  vy: number;
  tailLen: number;
  age: number;
  life: number;
}

/** Sparse, slowly twinkling stars with occasional shooting stars. Static when the user prefers reduced motion. */
export function startStarfield(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);

  const stars: Star[] = Array.from({ length: 140 }, () => {
    const bright = Math.random() < 0.08;
    return {
      x: Math.random() * w,
      y: Math.random() * h,
      r: bright ? 0.9 + Math.random() * 0.5 : 0.3 + Math.random() * 0.5,
      base: bright ? 0.55 : 0.12 + Math.random() * 0.25,
      phase: Math.random() * Math.PI * 2,
      speed: 0.4 + Math.random() * 0.8,
    };
  });

  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let shootingStar: ShootingStar | null = null;
  let shootIn = (10 + Math.random() * 12) * 1000;
  let lastTime = 0;

  function spawnShootingStar(): ShootingStar {
    const angle = (Math.random() * 36 - 18) * (Math.PI / 180);
    const speed = 400 + Math.random() * 160;
    const life = 600 + Math.random() * 300;
    const travel = speed * life / 1000;
    return {
      x: Math.random() * Math.max(10, w - travel * Math.cos(angle)),
      y: Math.random() * h * 0.6,
      vx: speed * Math.cos(angle),
      vy: speed * Math.sin(angle),
      tailLen: 50 + Math.random() * 60,
      age: 0,
      life,
    };
  }

  function draw(time: number): void {
    const dt = lastTime > 0 ? Math.min(time - lastTime, 100) : 16;
    lastTime = time;

    ctx!.clearRect(0, 0, w, h);
    const t = time / 1000;

    for (const s of stars) {
      const twinkle = still ? 1 : 0.75 + 0.25 * Math.sin(t * s.speed + s.phase);
      ctx!.globalAlpha = s.base * twinkle;
      ctx!.beginPath();
      ctx!.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx!.fillStyle = '#F2F2F4';
      ctx!.fill();
    }

    if (!still) {
      shootIn -= dt;
      if (shootIn <= 0 && !shootingStar) {
        shootingStar = spawnShootingStar();
        shootIn = (12 + Math.random() * 14) * 1000;
      }

      if (shootingStar) {
        const s = shootingStar;
        s.age += dt;
        const p = s.age / s.life;
        const alpha = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85;
        s.x += s.vx * dt / 1000;
        s.y += s.vy * dt / 1000;
        const dist = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
        const nx = s.vx / dist;
        const ny = s.vy / dist;
        const tailX = s.x - nx * s.tailLen;
        const tailY = s.y - ny * s.tailLen;
        const grad = ctx!.createLinearGradient(tailX, tailY, s.x, s.y);
        grad.addColorStop(0, 'rgba(242,242,244,0)');
        grad.addColorStop(1, `rgba(242,242,244,${(alpha * 0.65).toFixed(3)})`);
        ctx!.globalAlpha = 1;
        ctx!.beginPath();
        ctx!.moveTo(tailX, tailY);
        ctx!.lineTo(s.x, s.y);
        ctx!.strokeStyle = grad;
        ctx!.lineWidth = 1.2;
        ctx!.stroke();
        if (s.age >= s.life) shootingStar = null;
      }

      requestAnimationFrame(draw);
    }
  }

  requestAnimationFrame(draw);
}
