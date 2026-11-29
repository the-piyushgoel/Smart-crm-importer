/**
 * @module services/ai/providers/geminiProvider
 * @description Google Gemini API provider implementation.
 * Busy/rate-limit errors (429, 500, 503, 504) par ek baar same model dobara
 * try hota hai, phir config.fallbackModels mein diye models try hote hain.
 */

'use strict';

const logger = require('../../../utils/logger');
const { AIProviderError } = require('../../../errors');

const RETRYABLE_STATUS = new Set([429, 500, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class GeminiProvider {
  /**
   * @param {string} apiKey - Gemini API key.
   * @param {Object} config - Provider configuration (model, fallbackModels, maxTokens, temperature).
   */
  constructor(apiKey, config) {
    if (!apiKey) throw new Error('Gemini API key is required');
    this.apiKey = apiKey;
    this.config = config;
  }

  /**
   * Ek specific model par single request bhejta hai.
   * Retry ke laayak error par err.retryable = true set hota hai.
   *
   * @param {string} model
   * @param {string} systemPrompt
   * @param {string} userPrompt
   * @returns {Promise<string>}
   */
  async _callModel(model, systemPrompt, userPrompt) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: systemPrompt + '\n\n' + userPrompt }],
          },
        ],
        generationConfig: {
          temperature: this.config.temperature,
          maxOutputTokens: this.config.maxTokens,
        },
      }),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const err = new Error(data.error?.message || `Unknown API Error (HTTP ${response.status})`);
      err.status = response.status;
      err.retryable = RETRYABLE_STATUS.has(response.status);
      throw err;
    }

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error('Malformed response structure from Gemini API');
    }
    return text;
  }

  /**
   * Executes a mapping prompt against the Gemini API.
   *
   * @param {string} systemPrompt
   * @param {string} userPrompt
   * @returns {Promise<string>} Raw string response from the model.
   * @throws {AIProviderError} On HTTP or API errors.
   */
  async executeMapping(systemPrompt, userPrompt) {
    const startTime = Date.now();

    // Order: primary -> primary (retry) -> fallback models
    const models = [
      this.config.model,
      this.config.model,
      ...(this.config.fallbackModels || []),
    ];

    let lastError;

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      try {
        const text = await this._callModel(model, systemPrompt, userPrompt);
        logger.info('Gemini API request completed', {
          model,
          duration_ms: Date.now() - startTime,
        });
        return text;
      } catch (err) {
        lastError = err;
        logger.warn('Gemini API attempt failed', {
          model,
          status: err.status,
          error: err.message,
        });

        if (!err.retryable || i === models.length - 1) break;
        await sleep(i === 0 ? 2000 : 500);
      }
    }

    logger.error('Gemini API request failed', {
      duration_ms: Date.now() - startTime,
      error: lastError.message,
    });
    throw new AIProviderError(`Gemini Provider Error: ${lastError.message}`);
  }
}

module.exports = GeminiProvider;
