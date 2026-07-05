export interface GpuContext {
  device: GPUDevice;
  adapter: GPUAdapter;
  format: GPUTextureFormat;
  maxStorage: number; // granted maxStorageBufferBindingSize
}

export async function initGPU(): Promise<GpuContext> {
  if (!navigator.gpu) {
    throw new Error(
      'WebGPU is not available in this browser. Use a recent Chrome or Edge ' +
      '(or Firefox 141+) on a machine with a working GPU.',
    );
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    throw new Error(
      'No WebGPU adapter found. Your GPU or driver may not support WebGPU — ' +
      'try updating your browser and graphics drivers.',
    );
  }

  // The distribution buffers are large; ask for as much storage-binding room
  // as the adapter offers (capped — we never need more than ~512 MB).
  const cap = 512 * 1024 * 1024;
  const wantBinding = Math.min(adapter.limits.maxStorageBufferBindingSize, cap);
  const wantBuffer = Math.min(adapter.limits.maxBufferSize, cap);

  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: wantBinding,
      maxBufferSize: wantBuffer,
    },
  });

  device.addEventListener('uncapturederror', (ev) => {
    console.error('WebGPU error:', (ev as GPUUncapturedErrorEvent).error.message);
  });

  device.lost.then((info) => {
    if (info.reason !== 'destroyed') {
      showFatal(`GPU device lost: ${info.message}. Reload the page to restart.`);
    }
  });

  return {
    device,
    adapter,
    format: navigator.gpu.getPreferredCanvasFormat(),
    maxStorage: wantBinding,
  };
}

export function showFatal(message: string) {
  const el = document.getElementById('fatal')!;
  el.hidden = false;
  el.innerHTML = `
    <div class="box">
      <h2>Can't start the wind tunnel</h2>
      <p>${message}</p>
      <p style="margin-top:12px;color:#8b95a5">
        This app runs the simulation entirely on your GPU via WebGPU.
        Check <code>chrome://gpu</code> for WebGPU status, or see
        <a href="https://caniuse.com/webgpu" target="_blank">browser support</a>.
      </p>
    </div>`;
}
