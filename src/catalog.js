import fs from 'node:fs';

const imageBufferCache = new Map();

export function loadCatalog(catalogFilePath) {
  if (!catalogFilePath || !fs.existsSync(catalogFilePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(catalogFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.categories) || parsed.categories.length === 0) {
      return null;
    }
    return parsed;
  } catch (err) {
    console.warn(`Gagal membaca catalog.json (${err.message}).`);
    return null;
  }
}

/**
 * Mencocokkan input pelanggan (angka 1-15 atau nama kategori) ke salah satu kategori katalog.
 */
export function matchCategorySelection(catalog, plainText = '') {
  if (!catalog || !Array.isArray(catalog.categories)) return null;
  const normalized = (plainText || '').trim().toLowerCase();
  if (!normalized) return null;

  // 1) Cocokkan berdasarkan angka persis (misal "1", "2", ..., "15")
  if (/^\d{1,2}$/.test(normalized)) {
    const num = Number.parseInt(normalized, 10);
    const byNum = catalog.categories.find((c) => c.number === num);
    if (byNum) return byNum;
  }

  // 2) Cocokkan berdasarkan nama kategori / slug
  const byName = catalog.categories.find((c) => {
    const nameLower = (c.name || '').toLowerCase();
    const idLower = (c.id || '').toLowerCase().replace(/-/g, ' ');
    return (
      normalized === nameLower ||
      normalized === idLower ||
      (normalized.length >= 4 && nameLower.includes(normalized))
    );
  });
  return byName || null;
}

export function formatProductSpecsLine(product) {
  const specs = [];
  if (product.dimensi) specs.push(`Dimensi: ${product.dimensi}`);
  if (product.berat) specs.push(`Berat: ${product.berat}`);
  if (product.bebanStatis) specs.push(`Beban Statis: ${product.bebanStatis}`);
  if (product.kapasitas) specs.push(`Kapasitas: ${product.kapasitas}`);
  return specs.join(' • ');
}

export function formatCategorySummaryMessage(catalog, category, maxPhotos = 6) {
  const lines = [
    `📦 *Kategori ${category.number}: ${category.name}*`,
    `Total tersedia *${category.products.length} produk* di kategori ini:\n`,
  ];

  category.products.forEach((product, idx) => {
    const specs = formatProductSpecsLine(product);
    lines.push(`${idx + 1}. *${product.title}*${specs ? `\n   _${specs}_` : ''}`);
  });

  const shownPhotos = Math.min(category.products.length, maxPhotos);
  if (shownPhotos > 0) {
    if (category.products.length > shownPhotos) {
      lines.push(
        `\n📸 Berikut *${shownPhotos} foto pertama* dari ${category.products.length} produk (katalog lengkap: ${catalog.baseUrl}/products):`
      );
    } else {
      lines.push(`\n📸 Mengirimkan *${shownPhotos} foto produk* kategori *${category.name}*...`);
    }
  }

  return lines.join('\n');
}

export function formatProductPhotoCaption(category, product, index, totalShown) {
  const lines = [`*${product.title}*`];
  const specs = formatProductSpecsLine(product);
  if (specs) lines.push(specs);
  if (product.deskripsi) {
    const shortDesc =
      product.deskripsi.length > 220
        ? `${product.deskripsi.slice(0, 217).trim()}...`
        : product.deskripsi;
    lines.push(`\n${shortDesc}`);
  }
  lines.push(`\n_(Kategori ${category.number}: ${category.name} • Foto ${index + 1}/${totalShown})_`);
  return lines.join('\n');
}

export function buildAfterCategoryPayload(menuConfig, catalog) {
  const buttons = [
    { type: 'quick_reply', id: 'menu_produk', text: 'Daftar Kategori' },
    { type: 'quick_reply', id: menuConfig?.homeButton?.id || 'menu_home', text: menuConfig?.homeButton?.text || 'Menu Utama' },
    { type: 'quick_reply', id: 'menu_cs', text: 'Hubungi CS' },
  ];

  const body =
    `✅ Foto produk selesai dikirim.\n\n` +
    `Ketik angka *1–${catalog.categories.length}* jika ingin melihat kategori produk lain, atau tulis produk & jumlah yang dibutuhkan agar admin segera menyiapkan penawaran (RFQ) 🙏`;

  return {
    interactivePayload: {
      interactive: {
        body,
        footer: `Ketik 1–${catalog.categories.length} untuk kategori lain • 0 untuk Menu Utama`,
        nativeFlow: { buttons },
      },
    },
    fallbackTextPayload: {
      text: `${body}\n\n_(Ketik *0* untuk Menu Utama atau *Hubungi CS* untuk chat admin)_`,
    },
  };
}

export async function fetchProductImageBuffer(imageUrl, timeoutMs = 12000) {
  if (!imageUrl) return null;
  if (imageBufferCache.has(imageUrl)) {
    return imageBufferCache.get(imageUrl);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(imageUrl, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    // Simpan di cache (batasi maks 100 entri agar hemat RAM)
    if (imageBufferCache.size >= 100) {
      const oldestKey = imageBufferCache.keys().next().value;
      imageBufferCache.delete(oldestKey);
    }
    imageBufferCache.set(imageUrl, buffer);
    return buffer;
  } finally {
    clearTimeout(timer);
  }
}
