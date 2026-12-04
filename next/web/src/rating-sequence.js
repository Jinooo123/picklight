// 所有标签页在同一读写事务内分配序号，同一毫秒内点击也能区分先后。
export function nextRatingSequence() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("moment-ratings", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("counters");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction("counters", "readwrite");
      const counters = transaction.objectStore("counters");
      const previous = counters.get("sequence");
      let sequence;
      previous.onsuccess = () => {
        sequence = Math.max(Date.now(), (previous.result || 0) + 1);
        counters.put(sequence, "sequence");
      };
      transaction.oncomplete = () => {
        db.close();
        resolve(sequence);
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error || new Error("无法生成评分序号，请重试"));
      };
    };
  });
}
