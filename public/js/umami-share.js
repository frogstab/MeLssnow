(function (global) {
  // 缓存前缀，后面会拼接 shareId
  const cacheKeyPrefix = 'umami-share-cache-';
  const cacheTTL = 3600_000; // 1h

  // Umami Cloud 把分享 API 迁到了 /analytics/us/api，统计接口还需要
  // x-umami-share-context 请求头；自建 Umami 仍然使用 /api。
  // 以 / 开头的 baseUrl 表示走站内同域代理（如 /umami）访问 Umami Cloud，
  // 由部署平台的 Rewrite 转发（见 vercel.json）。
  function resolveApi(baseUrl) {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    let hostname = '';
    try {
      hostname = new URL(base, 'https://localhost').hostname;
    } catch {}
    const isCloud = base.startsWith('/') || hostname === 'cloud.umami.is';
    return {
      apiBase: `${base}${isCloud ? '/analytics/us/api' : '/api'}`,
      isCloud,
    };
  }

  async function fetchShareData(baseUrl, shareId) {
    const key = cacheKeyPrefix + shareId;
    const cached = localStorage.getItem(key);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Date.now() - parsed.timestamp < cacheTTL) {
          console.log('[Umami] Using cached token for', shareId);
          return parsed.value;
        }
      } catch {
        localStorage.removeItem(key);
      }
    }
    console.log('[Umami] Fetching new token for', shareId);
    const { apiBase, isCloud } = resolveApi(baseUrl);
    const res = await fetch(`${apiBase}/share/${shareId}`, {
      headers: isCloud ? { 'x-umami-share-context': '1' } : undefined,
    });
    if (!res.ok) {
      throw new Error('获取 Umami 分享信息失败: ' + res.status);
    }
    const data = await res.json();
    localStorage.setItem(key, JSON.stringify({ timestamp: Date.now(), value: data }));
    return data;
  }

  /**
   * 获取 Umami 分享数据（websiteId、token）
   * @param {string} baseUrl
   * @param {string} shareId
   * @returns {Promise<{websiteId: string, token: string}>}
   */
  global.getUmamiShareData = function (baseUrl, shareId) {
    if (!global.__umamiSharePromise) {
      global.__umamiSharePromise = fetchShareData(baseUrl, shareId).catch((err) => {
        delete global.__umamiSharePromise;
        throw err;
      });
    }
    return global.__umamiSharePromise;
  };

  global.clearUmamiShareCache = function (shareId) {
    const key = cacheKeyPrefix + shareId;
    localStorage.removeItem(key);
    // 兼容旧的 key
    localStorage.removeItem('umami-share-cache');
    delete global.__umamiSharePromise;
  };

  /**
   * 获取 Umami 统计数据
   * @param {string} baseUrl
   * @param {string} shareId
   * @param {object} queryParams
   * @returns {Promise<any>}
   */
  global.fetchUmamiStats = async function (baseUrl, shareId, queryParams) {
    async function doFetch(isRetry = false) {
      const { websiteId, token } = await global.getUmamiShareData(baseUrl, shareId);
      const { apiBase, isCloud } = resolveApi(baseUrl);
      const currentTimestamp = Date.now();
      
      // 构建参数，移除默认的 unit: 'hour'，只在 queryParams 没有指定时使用默认值
      const params = new URLSearchParams({
        startAt: '0',
        endAt: String(currentTimestamp),
        // unit: 'hour', // 暂时移除，视情况而定
        timezone: 'Asia/Shanghai',
        ...queryParams
      });

      // 新版 Umami Cloud 的 compare 只接受 prev / yoy，旧默认值 false 会返回 400
      if (params.has('compare') && !['prev', 'yoy'].includes(params.get('compare'))) {
        params.delete('compare');
      }
      
      const statsUrl = `${apiBase}/websites/${websiteId}/stats?${params.toString()}`;
      console.log('[Umami] Fetching stats:', statsUrl);

      const headers = { 'x-umami-share-token': token };
      if (isCloud) headers['x-umami-share-context'] = '1';
      
      const res = await fetch(statsUrl, { headers });

      if (!res.ok) {
        if (res.status === 401 && !isRetry) {
          console.warn('[Umami] Token expired or invalid, retrying...');
          global.clearUmamiShareCache(shareId);
          return doFetch(true);
        }
        throw new Error('获取统计数据失败: ' + res.status);
      }

      const json = await res.json();
      return json;
    }

    return doFetch();
  };

})(window);
