// ============================================================
// 测试夹具：将连锁顺序/档位钉回旧版固定表
// （Grok/Gemini=低、智谱/DeepSeek/Kimi=中、Claude/GPT=高）。
// 连锁顺序现在由 aihot.news 排行榜每日更新（js/model-order.js），
// 依赖固定下标与档位数值的旧断言用本夹具保持可复现；
// 其余测试（test_ui/test_ai_*/test_dead_tile 等）直接跑当日真实顺序作为活覆盖。
// ============================================================

'use strict';

module.exports = function applyLegacyChains(E) {
  E.applyChains([
    { vendor: 'xai',       name: 'Grok',     color: '#000000', tier: 0, logo: 'logos/xai.svg' },
    { vendor: 'google',    name: 'Gemini',   color: '#7C5CFC', tier: 0, logo: 'logos/gemini.png' },
    { vendor: 'z-ai',      name: '智谱',     color: '#000000', tier: 1, logo: 'logos/z-ai.svg' },
    { vendor: 'deepseek',  name: 'DeepSeek', color: '#4D6BFE', tier: 1, logo: 'logos/deepseek.jpg' },
    { vendor: 'moonshot',  name: 'Kimi',     color: '#007AFF', tier: 1, logo: 'logos/moonshot.svg' },
    { vendor: 'anthropic', name: 'Claude',   color: '#D97757', tier: 2, logo: 'logos/anthropic.svg' },
    { vendor: 'openai',    name: 'GPT',      color: '#000000', tier: 2, logo: 'logos/openai.svg' }
  ], { source: 'test-legacy', updatedAt: 'pinned' });
};
