const PYTHON_API_BASE = (import.meta.env.VITE_PYTHON_ENGINE_URL || '/api').replace(/\/$/, '');
const PYTHON_TIMEOUT_MS = 90_000;
const REQUIRED_CAPABILITIES = [
  'arabic-31',
  'arabic-manual-contextual-forms',
  'arabic-hamza-composition',
  'arabic-dot-families',
  'ttf',
  'opentype-gsub',
  'harfbuzz-shape',
];

export class PythonEngineUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PythonEngineUnavailableError';
  }
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = PYTHON_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
      headers: { 'X-GlyphForge-Client': 'browser-v1', ...(init.headers || {}) },
    });
  } finally {
    window.clearTimeout(timeout);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return 'انتهت مهلة الاتصال بمحرك Python';
  }
  return error instanceof Error ? error.message : 'سبب غير معروف';
}

export async function checkPythonFontEngine(): Promise<void> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${PYTHON_API_BASE}/health`,
      { headers: { Accept: 'application/json' } },
      5_000,
    );
  } catch (error) {
    throw new PythonEngineUnavailableError(`تعذر الاتصال بمحرك Python: ${errorMessage(error)}`);
  }

  if (!response.ok) {
    throw new PythonEngineUnavailableError(`فشل فحص محرك Python (HTTP ${response.status})`);
  }

  let health: unknown;
  try {
    health = await response.json();
  } catch {
    throw new PythonEngineUnavailableError('استجابة فحص محرك Python ليست JSON صالحًا');
  }

  if (!health || typeof health !== 'object') {
    throw new PythonEngineUnavailableError('استجابة فحص محرك Python غير صالحة');
  }

  const status = 'status' in health ? health.status : undefined;
  const protocol = 'protocol' in health ? health.protocol : undefined;
  const capabilities = 'capabilities' in health ? health.capabilities : undefined;
  if (
    status !== 'ready' ||
    protocol !== 2 ||
    !Array.isArray(capabilities) ||
    !REQUIRED_CAPABILITIES.every(capability => capabilities.includes(capability))
  ) {
    throw new PythonEngineUnavailableError(
      'محرك Python غير متوافق أو لا يدعم متطلبات بناء الخط العربي؛ تحقق من إصدار الخدمة.',
    );
  }
}

async function requestPythonBuild(path: string, form: FormData): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetchWithTimeout(`${PYTHON_API_BASE}${path}`, {
        method: 'POST',
        body: form,
      });
      if (response.ok || (response.status >= 400 && response.status < 500)) return response;
      lastError = new Error(`أعاد محرك Python الخطأ HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    if (attempt < 3) {
      await new Promise(resolve => window.setTimeout(resolve, attempt * 1200));
    }
  }

  throw new PythonEngineUnavailableError(
    `تعذر بناء الخط بعد 3 محاولات: ${errorMessage(lastError)}`,
  );
}

export function requestPythonFontBuild(form: FormData): Promise<Response> {
  return requestPythonBuild('/build-font', form);
}

export function requestPythonContextualFontBuild(form: FormData): Promise<Response> {
  return requestPythonBuild('/build-font-contextual', form);
}

export async function requestNotoReferenceFont(): Promise<Blob> {
  let response: Response;
  try {
    response = await fetchWithTimeout(`${PYTHON_API_BASE}/reference-font`, {}, 15_000);
  } catch (error) {
    throw new PythonEngineUnavailableError(`تعذر تنزيل خط Noto المرجعي: ${errorMessage(error)}`);
  }
  if (!response.ok) {
    throw new PythonEngineUnavailableError(`فشل تنزيل خط Noto المرجعي (HTTP ${response.status})`);
  }
  const font = await response.blob();
  const signature = new Uint8Array(await font.slice(0, 4).arrayBuffer());
  if (
    signature.length !== 4 ||
    signature[0] !== 0 ||
    signature[1] !== 1 ||
    signature[2] !== 0 ||
    signature[3] !== 0
  ) {
    throw new PythonEngineUnavailableError('استجابة خط Noto المرجعي ليست ملف TTF صالحًا');
  }
  return font;
}

export async function pythonResponseError(response: Response): Promise<string> {
  const body = await response.text();
  if (body) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && 'detail' in parsed && typeof parsed.detail === 'string') {
        return parsed.detail;
      }
    } catch {
      return body;
    }
    return body;
  }
  return `رفض محرك Python الطلب (HTTP ${response.status})`;
}
