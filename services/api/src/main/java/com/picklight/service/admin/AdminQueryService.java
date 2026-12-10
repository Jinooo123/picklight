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
            item.put("url", base + media.getStorageKey());
            item.put("mediaType", media.getMimeType() != null && media.getMimeType().startsWith("video/")
                    ? "VIDEO" : "IMAGE");
            grouped.computeIfAbsent(media.getPostId(), key -> new ArrayList<>()).add(item);
        }
        return grouped;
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
