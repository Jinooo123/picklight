package com.picklight.service.admin;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.picklight.common.BizException;
import com.picklight.common.ErrorCode;
import com.picklight.common.Result;
import com.picklight.domain.admin.AdminOperation;
import com.picklight.domain.user.User;
import com.picklight.dto.AdminDtos;
import com.picklight.dto.AdminPostRow;
import com.picklight.repository.AdminOperationMapper;
import com.picklight.repository.AdminPostMapper;
import com.picklight.repository.UserMapper;

/** 管理端只读查询：用户列表、内容列表、审核详情。 */
@Service
public class AdminQueryService {

    private static final int MAX_PAGE_SIZE = 100;

    private final UserMapper users;
    private final AdminPostMapper posts;
    private final AdminOperationMapper operations;

    public AdminQueryService(UserMapper users, AdminPostMapper posts, AdminOperationMapper operations) {
        this.users = users;
        this.posts = posts;
        this.operations = operations;
    }

    /** 页码从 1 起；非法值兜底而不是报错，避免前端传空串直接 500。 */
    static int safePage(int page) {
        return Math.max(1, page);
    }

    static int safeSize(int pageSize) {
        if (pageSize <= 0) {
            return 10;
        }
        return Math.min(pageSize, MAX_PAGE_SIZE);
    }

    @Transactional(readOnly = true)
    public Result users(int page, int pageSize, String keyword, String status) {
        int safeP = safePage(page);
        int safeS = safeSize(pageSize);
        long total = users.countByFilter(keyword, status);
        List<User> rows = users.page(keyword, status, safeS, (safeP - 1) * safeS);

        List<Map<String, Object>> items = new ArrayList<>();
        for (User user : rows) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", user.getId());
            item.put("username", user.getUsername());
            item.put("role", user.getRole());
            item.put("status", user.getStatus());
            item.put("createdAt", user.getCreatedAt());
            items.add(item);
        }
        return Result.page(items, total, safeP, safeS);
    }

    @Transactional(readOnly = true)
    public Result posts(int page, int pageSize, String keyword, String status, String mediaBaseUrl) {
        int safeP = safePage(page);
        int safeS = safeSize(pageSize);
        long total = posts.countByFilter(keyword, status);
        List<AdminPostRow> rows = posts.page(keyword, status, safeS, (safeP - 1) * safeS);

        Map<Long, List<String>> tagMap = tagMapOf(rows);
        List<Map<String, Object>> items = new ArrayList<>();
        for (AdminPostRow row : rows) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", row.getId());
            item.put("authorId", row.getAuthorId());
            item.put("authorName", row.getAuthorName());
            item.put("body", row.getBody());
            item.put("status", row.getStatus());
            item.put("createdAt", row.getCreatedAt());
            item.put("commentCount", row.getCommentCount());
            item.put("tags", tagMap.getOrDefault(row.getId(), List.of()));
            items.add(item);
        }
        return Result.page(items, total, safeP, safeS);
    }

    @Transactional(readOnly = true)
    public Map<String, Object> postDetail(long id, String mediaBaseUrl) {
        AdminPostRow row = posts.findRow(id);
        if (row == null) {
            throw new BizException(ErrorCode.NOT_FOUND);
        }

        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("id", row.getId());
        detail.put("authorId", row.getAuthorId());
        detail.put("authorName", row.getAuthorName());
        detail.put("body", row.getBody());
        detail.put("status", row.getStatus());
        detail.put("createdAt", row.getCreatedAt());
        detail.put("commentCount", row.getCommentCount());
        detail.put("tags", tagMapOf(List.of(row)).getOrDefault(row.getId(), List.of()));
        detail.put("media", mediaOf(List.of(row), mediaBaseUrl).getOrDefault(row.getId(), List.of()));
        detail.put("comments", commentListOf(id));
        detail.put("operations", operationListOf(id));
        detail.put("ratingCount", posts.ratingCount(id));
        detail.put("averageScore", Math.round(posts.averageScore(id) * 10) / 10.0);
        return detail;
    }

    private Map<Long, List<String>> tagMapOf(List<AdminPostRow> rows) {
        if (rows.isEmpty()) {
            return Map.of();
        }
        List<Long> ids = rows.stream().map(AdminPostRow::getId).toList();
        return posts.tagsOf(ids).stream().collect(Collectors.groupingBy(
                AdminDtos.TagRow::getPostId,
                Collectors.mapping(AdminDtos.TagRow::getName, Collectors.toList())));
    }

    private Map<Long, List<Map<String, Object>>> mediaOf(List<AdminPostRow> rows, String mediaBaseUrl) {
        if (rows.isEmpty()) {
            return Map.of();
        }
        List<Long> ids = rows.stream().map(AdminPostRow::getId).toList();
        String base = mediaBaseUrl == null ? "" : mediaBaseUrl;
        Map<Long, List<Map<String, Object>>> grouped = new LinkedHashMap<>();
        for (AdminDtos.MediaRow media : posts.mediaOf(ids)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", media.getId());
            item.put("url", resolveUrl(base, media.getStorageKey(), media.getMimeType()));
            item.put("mediaType", media.getMimeType() != null && media.getMimeType().startsWith("video/")
                    ? "VIDEO" : "IMAGE");
            grouped.computeIfAbsent(media.getPostId(), key -> new ArrayList<>()).add(item);
        }
        return grouped;
    }

    /**
     * 把存储键换成可访问地址。
     *
     * <p>演示数据的存储键以 {@code seed/} 开头，本身没有真实文件；这里直接生成一张内联 SVG，
     * 让审核详情里的「核对原图 → 点开预览」在离线环境也能走通。真实上传的文件键仍按
     * {@code 媒体基地址 + 存储键} 拼接，行为不变。
     */
    private String resolveUrl(String base, String storageKey, String mimeType) {
        if (storageKey == null || storageKey.isBlank()) {
            return "";
        }
        if (storageKey.startsWith("data:") || storageKey.startsWith("http://") || storageKey.startsWith("https://")) {
            return storageKey;
        }
        if (storageKey.startsWith("seed/") && mimeType != null && mimeType.startsWith("image/")) {
            return seedImage(storageKey);
        }
        if (storageKey.startsWith("seed/")) {
            // 种子视频没有实际文件，返回空串让前端显示说明，而不是发一个必然 404 的请求
            return "";
        }
        return base + storageKey;
    }

    private String seedImage(String storageKey) {
        String[] palette = {
                "#e8743b", "#2f6f8f", "#6a4c93", "#2a9d8f", "#b56576", "#4a6fa5"
        };
        String color = palette[Math.floorMod(storageKey.hashCode(), palette.length)];
        String label = storageKey.replace("seed/", "").replaceAll("\\.(jpg|jpeg|png|webp)$", "");
        String svg = "<svg xmlns='http://www.w3.org/2000/svg' width='640' height='480'>"
                + "<rect width='640' height='480' fill='" + color + "'/>"
                + "<circle cx='520' cy='90' r='60' fill='rgba(255,255,255,0.18)'/>"
                + "<rect x='0' y='330' width='640' height='150' fill='rgba(0,0,0,0.22)'/>"
                + "<text x='36' y='392' font-size='40' fill='#ffffff' font-family='sans-serif'>"
                + "拾光圈 · " + label + "</text>"
                + "<text x='36' y='432' font-size='22' fill='rgba(255,255,255,0.85)' font-family='sans-serif'>"
                + "演示原图</text></svg>";
        return "data:image/svg+xml;base64,"
                + java.util.Base64.getEncoder().encodeToString(svg.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private List<Map<String, Object>> commentListOf(long postId) {
        List<Map<String, Object>> items = new ArrayList<>();
        for (AdminDtos.CommentRow comment : posts.commentsOf(postId)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", comment.getId());
            item.put("postId", comment.getPostId());
            item.put("authorId", comment.getAuthorId());
            item.put("authorName", comment.getAuthorName());
            item.put("body", comment.getBody());
            item.put("createdAt", comment.getCreatedAt());
            items.add(item);
        }
        return items;
    }

    private List<Map<String, Object>> operationListOf(long postId) {
        List<Map<String, Object>> items = new ArrayList<>();
        for (AdminOperation op : operations.findByTarget(AdminOperation.TARGET_POST, postId)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", op.getId());
            item.put("action", op.getAction());
            item.put("reason", op.getReason());
            item.put("operator", op.getOperatorName());
            item.put("createdAt", op.getCreatedAt());
            items.add(item);
        }
        return items;
    }
}
