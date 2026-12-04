// 在同一个评论顺序版本下拼页。翻页期间列表改变时，服务端返回新版第一页。
export async function readCommentWindow(request, id, targetPage, earlierItems, earlierVersion, isCurrent) {
  let items = earlierItems;
  let orderVersion = earlierVersion;
  let requestedPage = targetPage;
  let restarted = false;
  for (;;) {
    let path = "/posts/" + id + "/comments?page=" + requestedPage;
    if (requestedPage > 1 && orderVersion !== undefined)
      path += "&orderVersion=" + encodeURIComponent(orderVersion);
    const result = await request(path);
    if (!isCurrent()) return null;
    items = result.page === 1 ? result.items : items.concat(result.items);
    const reset = result.page < requestedPage;
    const hasMore = result.page * result.pageSize < result.total;
    // 持续写入时只自动重读一次，交付最新的一致前缀，用户仍能继续翻页。
    if (!hasMore || result.page >= targetPage || (reset && restarted))
      return { ...result, items, hasMore };
    if (reset) restarted = true;
    orderVersion = result.orderVersion;
    requestedPage = result.page + 1;
  }
}
