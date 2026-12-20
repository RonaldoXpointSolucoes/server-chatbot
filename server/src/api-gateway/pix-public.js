import express from 'express';
import { getPublicPixChargeByCode } from '../pix/pix-link-service.js';

/**
 * Public, unauthenticated, CORS-enabled read-only endpoint for 1-click Pix Checkout (`/pix/:code`).
 * Mounted at both `/api/v1/pix/public/:code` and `/v1/pix/public/:code`.
 */
export function createPixPublicRouter({ supabaseClient = undefined } = {}) {
  const router = express.Router();

  router.options('/public/:code', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    return res.status(204).end();
  });

  router.get('/public/:code', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    try {
      const code = String(req.params.code || '').trim();
      if (!/^[A-Za-z0-9]{6,24}$/.test(code)) {
        return res.status(404).json({
          error: 'Link de pagamento Pix inválido ou não encontrado.',
          code: 'PIX_LINK_NOT_FOUND'
        });
      }

      const charge = await getPublicPixChargeByCode(code, { supabaseClient });
      if (!charge) {
        return res.status(404).json({
          error: 'Cobrança Pix não encontrada ou expirada.',
          code: 'PIX_LINK_NOT_FOUND'
        });
      }

      return res.status(200).json(charge);
    } catch (err) {
      console.error('[PixPublicAPI] Erro ao consultar cobrança Pix pública:', err?.message || err);
      return res.status(500).json({
        error: 'Erro interno ao carregar cobrança Pix.',
        code: 'PIX_LINK_INTERNAL_ERROR'
      });
    }
  });

  return router;
}

export default createPixPublicRouter();
