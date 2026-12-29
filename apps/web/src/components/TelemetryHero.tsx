import { useEffect, useRef } from 'react';

export interface TelemetryHeroProps {
  readonly serviceCount: number;
  readonly healthyCount: number;
  readonly staleCount: number;
  readonly openIncidentCount: number;
  readonly theme: 'dark' | 'light';
}

const VERTEX_SHADER_SOURCE = `
  attribute vec2 a_position;
  varying vec2 v_uv;
  void main() {
    v_uv = a_position * 0.5 + 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER_SOURCE = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec2 u_resolution;
  uniform float u_activity;
  uniform float u_light;

  float waveTrace(vec2 uv, float freq, float speed, float amp, float offset, float phase) {
    float x = uv.x * freq + u_time * speed + phase;
    float y = offset + sin(x) * amp + sin(x * 2.13 - u_time * speed * 0.65) * (amp * 0.38);
    float dist = abs(uv.y - y);
    return smoothstep(0.016, 0.0, dist);
  }

  void main() {
    vec2 uv = v_uv;
    float aspect = u_resolution.x / max(u_resolution.y, 1.0);

    // Subtle oscilloscope grid (WebGL1-safe, no derivatives extension required)
    vec2 gridUv = vec2(uv.x * aspect * 5.0, uv.y * 4.0);
    vec2 gridCell = abs(fract(gridUv - 0.5) - 0.5);
    float gridLine = max(
      smoothstep(0.022, 0.0, gridCell.x),
      smoothstep(0.028, 0.0, gridCell.y)
    );

    // Layered cobalt telemetry traces (single primary accent hue)
    float speedScale = mix(0.65, 1.25, u_activity);
    float ampScale = mix(0.065, 0.115, u_activity);

    float w1 = waveTrace(uv, 7.5, 0.9 * speedScale, ampScale, 0.52, 0.0);
    float w2 = waveTrace(uv, 11.2, -0.55 * speedScale, ampScale * 0.68, 0.46, 1.7);
    float w3 = waveTrace(uv, 4.8, 0.4 * speedScale, ampScale * 0.5, 0.58, 3.1);

    // Soft glow envelope under primary trace
    float primaryY = 0.52 + sin(uv.x * 7.5 + u_time * 0.9 * speedScale) * ampScale;
    float glow = exp(-abs(uv.y - primaryY) * 9.5) * 0.42;

    // Fade waves gently toward the left where hero typography sits
    float rightBias = smoothstep(0.08, 0.62, uv.x);

    vec3 darkBg = vec3(0.063, 0.082, 0.122);
    vec3 lightBg = vec3(0.955, 0.968, 0.988);
    vec3 bg = mix(darkBg, lightBg, u_light);

    vec3 darkAccent = vec3(0.24, 0.52, 0.98);
    vec3 lightAccent = vec3(0.114, 0.306, 0.847);
    vec3 accent = mix(darkAccent, lightAccent, u_light);

    float gridOpacity = mix(0.06, 0.075, u_light) * rightBias;
    vec3 color = mix(bg, accent, gridLine * gridOpacity);

    float traceEnergy = (w1 * 0.9 + w2 * 0.45 + w3 * 0.28 + glow) * rightBias;
    float traceMix = clamp(traceEnergy * mix(0.82, 0.55, u_light), 0.0, 0.92);
    color = mix(color, accent, traceMix);

    gl_FragColor = vec4(color, 1.0);
  }
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * Compact GPU-accelerated WebGL telemetry wavefield hero for Overview.
 * Gracefully degrades to a static CSS surface when WebGL is unavailable and
 * renders a single still frame when prefers-reduced-motion is active.
 */
export function TelemetryHero({
  serviceCount,
  healthyCount,
  staleCount,
  openIncidentCount,
  theme,
}: TelemetryHeroProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activity = openIncidentCount > 0 ? 1 : staleCount > 0 ? 0.6 : 0.15;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || typeof WebGLRenderingContext === 'undefined') return;

    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl', {
        alpha: false,
        antialias: true,
        powerPreference: 'low-power',
      });
    } catch {
      gl = null;
    }
    if (gl === null) return;

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    if (vert === null || frag === null) {
      if (vert !== null) gl.deleteShader(vert);
      if (frag !== null) gl.deleteShader(frag);
      return;
    }

    const program = gl.createProgram();
    if (program === null) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      return;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, 'a_position');
    const timeLoc = gl.getUniformLocation(program, 'u_time');
    const resLoc = gl.getUniformLocation(program, 'u_resolution');
    const activityLoc = gl.getUniformLocation(program, 'u_activity');
    const lightLoc = gl.getUniformLocation(program, 'u_light');

    const resize = (): void => {
      if (gl === null) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    const startTime = performance.now();

    const draw = (now: number): void => {
      if (gl === null) return;
      resize();
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(timeLoc, (now - startTime) * 0.001);
      gl.uniform2f(resLoc, canvas.width, canvas.height);
      gl.uniform1f(activityLoc, activity);
      gl.uniform1f(lightLoc, theme === 'light' ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            resize();
            if (reducedMotion) draw(performance.now());
          })
        : null;
    observer?.observe(canvas);

    draw(startTime);

    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      gl?.deleteBuffer(buffer);
      gl?.deleteProgram(program);
    };
  }, [activity, theme]);

  const headline =
    serviceCount === 0
      ? 'Real-time service telemetry'
      : openIncidentCount > 0
        ? `${String(openIncidentCount)} active ${openIncidentCount === 1 ? 'incident' : 'incidents'} requiring triage`
        : staleCount > 0
          ? `${String(staleCount)} stale ${staleCount === 1 ? 'service' : 'services'} detected`
          : 'All monitored services operating normally';

  const detailLine =
    serviceCount === 0
      ? 'Register a service below to stream heartbeats, track latency thresholds, and map dependencies.'
      : `${String(healthyCount)} of ${String(serviceCount)} ${serviceCount === 1 ? 'service' : 'services'} reporting live heartbeats.`;

  return (
    <section
      className="telemetry-hero"
      aria-label="Fleet telemetry status"
      data-testid="telemetry-hero"
    >
      <canvas ref={canvasRef} className="telemetry-hero-canvas" aria-hidden="true" />
      <div className="telemetry-hero-scrim" aria-hidden="true" />
      <div className="telemetry-hero-content">
        <h2 className="telemetry-hero-title">{headline}</h2>
        <p className="telemetry-hero-subtitle tabular">{detailLine}</p>
      </div>
    </section>
  );
}
