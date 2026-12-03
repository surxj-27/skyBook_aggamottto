import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('skybook_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export function extractErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  return (
    err?.response?.data?.error?.message ||
    err?.response?.data?.message ||
    err?.message ||
    fallback
  );
}

async function fetchAuthenticatedPdfBlob(endpoint) {
  try {
    const response = await apiClient.get(endpoint, {
      responseType: 'blob',
      headers: { Accept: 'application/pdf' },
    });

    const contentType = String(response.headers?.['content-type'] || response.data?.type || '');
    if (contentType.includes('application/json')) {
      const text = await response.data.text();
      const parsed = JSON.parse(text);
      throw new Error(parsed?.error?.message || parsed?.message || 'Unable to generate PDF.');
    }

    const blob =
      response.data instanceof Blob
        ? new Blob([response.data], { type: 'application/pdf' })
        : new Blob([response.data], { type: 'application/pdf' });

    if (blob.size === 0) {
      throw new Error('Received an empty PDF file from server.');
    }

    const disposition = String(response.headers?.['content-disposition'] || '');
    const match = disposition.match(/filename="([^"]+)"/i);
    return {
      blob,
      serverFilename: match?.[1] || null,
    };
  } catch (err) {
    if (err?.response?.data instanceof Blob) {
      try {
        const text = await err.response.data.text();
        const parsed = JSON.parse(text);
        throw new Error(parsed?.error?.message || parsed?.message || 'PDF download failed.');
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.message !== 'PDF download failed.') {
          // If JSON.parse failed, fall through to default error
        } else {
          throw parseErr;
        }
      }
    }
    throw err;
  }
}

export async function downloadAuthenticatedPdf(endpoint, filename) {
  const { blob, serverFilename } = await fetchAuthenticatedPdfBlob(endpoint);
  const blobUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.setAttribute('download', serverFilename || filename);
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
}

export async function openAuthenticatedPdf(endpoint) {
  const { blob } = await fetchAuthenticatedPdfBlob(endpoint);
  const blobUrl = window.URL.createObjectURL(blob);
  const win = window.open(blobUrl, '_blank', 'noopener,noreferrer');
  if (!win) {
    // Fallback to download if popup blocker prevented opening new tab
    const link = document.createElement('a');
    link.href = blobUrl;
    link.target = '_blank';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
  setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
}
