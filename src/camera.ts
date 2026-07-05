import { mat4, vec3 } from 'wgpu-matrix';

export class OrbitCamera {
  target = vec3.fromValues(5, 0.7, 0);
  distance = 9;
  yaw = -0.6; // radians around Y
  pitch = 0.32;
  fov = (45 * Math.PI) / 180;

  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    let dragging = 0; // 1 = orbit, 2 = pan
    let lastX = 0, lastY = 0;

    canvas.addEventListener('pointerdown', (e) => {
      dragging = e.button === 0 && !e.shiftKey ? 1 : 2;
      lastX = e.clientX; lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointerup', () => (dragging = 0));
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      if (dragging === 1) {
        this.yaw -= dx * 0.006;
        this.pitch = Math.min(1.45, Math.max(-0.15, this.pitch + dy * 0.006));
      } else {
        const s = this.distance * 0.0016;
        const right = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)] as const;
        const upish = [Math.sin(this.yaw) * Math.sin(this.pitch), Math.cos(this.pitch), Math.cos(this.yaw) * Math.sin(this.pitch)] as const;
        this.target[0] += (-dx * right[0] + dy * upish[0]) * s;
        this.target[1] = Math.max(0, this.target[1] + dy * upish[1] * s);
        this.target[2] += (-dx * right[2] + dy * upish[2]) * s;
      }
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.distance = Math.min(40, Math.max(2, this.distance * Math.exp(e.deltaY * 0.001)));
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  eye(): Float32Array {
    const cp = Math.cos(this.pitch);
    return vec3.fromValues(
      this.target[0] - Math.sin(this.yaw) * cp * this.distance,
      this.target[1] + Math.sin(this.pitch) * this.distance,
      this.target[2] - Math.cos(this.yaw) * cp * this.distance,
    ) as Float32Array;
  }

  viewProj(): Float32Array {
    const aspect = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    const proj = mat4.perspective(this.fov, aspect, 0.05, 300);
    const view = mat4.lookAt(this.eye(), this.target, vec3.fromValues(0, 1, 0));
    return mat4.multiply(proj, view) as Float32Array;
  }
}
