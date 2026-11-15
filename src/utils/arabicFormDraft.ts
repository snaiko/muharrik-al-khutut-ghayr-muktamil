import { ARABIC_CONTEXTUAL_FORM_UPLOADS } from '@/data/arabicLetters';

const DATABASE_NAME = 'glyphforge-arabic-form-drafts';
const DATABASE_VERSION = 1;
const STORE_NAME = 'form-images';
const RECORD_FORMAT = 'glyphforge-arabic-form-image';
const RECORD_VERSION = 1;
const VALID_FORM_KEYS = new Set(ARABIC_CONTEXTUAL_FORM_UPLOADS.map(form => form.key));

interface StoredArabicFormImage {
  key: string;
  format: typeof RECORD_FORMAT;
  version: typeof RECORD_VERSION;
  name: string;
  type: string;
  lastModified: number;
  blob: Blob;
}

function openDraftDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('التخزين المحلي غير متاح في هذا المتصفح.'));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(new Error('تعذر فتح مساحة حفظ أشكال الحروف محليًا.'));
    request.onblocked = () => reject(new Error('تحديث مساحة الحفظ محجوب؛ أغلق نوافذ المختبر الأخرى ثم أعد المحاولة.'));
  });
}

function validateStoredImage(value: unknown): StoredArabicFormImage {
  if (typeof value !== 'object' || value === null) {
    throw new Error('عُثر على سجل صورة محفوظ غير صالح؛ لم يتم تغييره.');
  }

  const record = value as Partial<StoredArabicFormImage>;
  if (
    record.format !== RECORD_FORMAT ||
    record.version !== RECORD_VERSION ||
    typeof record.key !== 'string' ||
    !VALID_FORM_KEYS.has(record.key) ||
    typeof record.name !== 'string' ||
    typeof record.type !== 'string' ||
    typeof record.lastModified !== 'number' ||
    !(record.blob instanceof Blob)
  ) {
    throw new Error('صيغة البيانات المحلية غير معروفة أو تالفة؛ لم يتم استبدالها.');
  }

  return record as StoredArabicFormImage;
}

export async function loadArabicFormDraft(): Promise<Record<string, File>> {
  const database = await openDraftDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).getAll();
    let result: Record<string, File> | undefined;

    request.onsuccess = () => {
      try {
        const files: Record<string, File> = {};
        for (const rawRecord of request.result as unknown[]) {
          const record = validateStoredImage(rawRecord);
          files[record.key] = new File([record.blob], record.name, {
            type: record.type,
            lastModified: record.lastModified,
          });
        }
        result = files;
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    transaction.oncomplete = () => {
      database.close();
      if (result) resolve(result);
      else reject(new Error('تعذر استعادة صور الأشكال المحفوظة.'));
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error('تعذر قراءة صور الأشكال المحفوظة.'));
    };
    transaction.onabort = () => {
      database.close();
      reject(new Error('تم إيقاف قراءة بيانات الأشكال المحفوظة.'));
    };
  });
}

export async function saveArabicFormImages(images: Record<string, File>): Promise<void> {
  const database = await openDraftDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);

    for (const [key, file] of Object.entries(images)) {
      if (!VALID_FORM_KEYS.has(key)) {
        transaction.abort();
        database.close();
        reject(new Error(`مفتاح شكل الحرف غير معروف: ${key}`));
        return;
      }
      const record: StoredArabicFormImage = {
        key,
        format: RECORD_FORMAT,
        version: RECORD_VERSION,
        name: file.name,
        type: file.type,
        lastModified: file.lastModified,
        blob: file,
      };
      store.put(record);
    }

    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error('تعذر حفظ الصور محليًا؛ تحقق من مساحة التخزين في المتصفح.'));
    };
    transaction.onabort = () => {
      database.close();
      reject(new Error('أُلغي حفظ الصور محليًا؛ لم يتم تأكيد حفظها.'));
    };
  });
}

export async function deleteArabicFormImage(key: string): Promise<void> {
  if (!VALID_FORM_KEYS.has(key)) throw new Error(`مفتاح شكل الحرف غير معروف: ${key}`);
  const database = await openDraftDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(key);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error('تعذر حذف صورة الشكل من التخزين المحلي.'));
    };
    transaction.onabort = () => {
      database.close();
      reject(new Error('أُلغي حذف الصورة؛ ما زالت بياناتها محفوظة.'));
    };
  });
}

export async function clearArabicFormDraft(): Promise<void> {
  const database = await openDraftDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).clear();
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error('تعذر مسح صور الأشكال من التخزين المحلي.'));
    };
    transaction.onabort = () => {
      database.close();
      reject(new Error('أُلغي مسح صور الأشكال؛ بقيت البيانات محفوظة.'));
    };
  });
}
