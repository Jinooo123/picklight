package com.picklight.controller;

import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

import com.picklight.auth.CurrentUser;
import com.picklight.common.Result;
import com.picklight.domain.user.User;
import com.picklight.service.admin.AdminActionService;
import com.picklight.service.admin.AdminQueryService;

import jakarta.servlet.http.HttpServletRequest;

/**
 * 审核工作台的接口集合。权限由 AdminInterceptor 统一拦截（/api/v1/admin/**）。
 *
 * <p>契约见 docs/08-api-contract.md 第 12 节；返回体统一 {code,message,data}，
 * 分页 data 固定 {items,total,page,pageSize}。
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminController {

    public record StatusRequest(String status, String reason) {
    }

    private final AdminQueryService queries;
    private final AdminActionService actions;

    public AdminController(AdminQueryService queries, AdminActionService actions) {
        this.queries = queries;
        this.actions = actions;
    }

    @GetMapping("/users")
    public Result listUsers(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String status) {
        return queries.users(page, pageSize, keyword, status);
    }

    @PatchMapping("/users/{id}/status")
    public Result changeUserStatus(@PathVariable long id,
            @RequestBody(required = false) StatusRequest body,
            HttpServletRequest request) {
        User admin = CurrentUser.requireAdmin(request);
        String status = body == null ? null : body.status();
        return Result.ok(actions.changeUserStatus(id, status, admin));
    }

    @GetMapping("/posts")
    public Result listPosts(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String status) {
        return queries.posts(page, pageSize, keyword, status, mediaBaseUrl());
    }

    @GetMapping("/posts/{id}")
    public Result postDetail(@PathVariable long id) {
        return Result.ok(queries.postDetail(id, mediaBaseUrl()));
    }

    @PatchMapping("/posts/{id}/status")
    public Result changePostStatus(@PathVariable long id,
            @RequestBody(required = false) StatusRequest body,
            HttpServletRequest request) {
        User admin = CurrentUser.requireAdmin(request);
        String status = body == null ? null : body.status();
        String reason = body == null ? null : body.reason();
        return Result.ok(actions.changePostStatus(id, status, reason, admin));
    }

    @DeleteMapping("/comments/{id}")
    public Result deleteComment(@PathVariable long id, HttpServletRequest request) {
        User admin = CurrentUser.requireAdmin(request);
        actions.deleteComment(id, admin);
        return Result.ok();
    }

    /** 与 PostController 保持一致：媒体 URL 由当前请求的主机拼出来，不写死域名。 */
    private String mediaBaseUrl() {
        return ServletUriComponentsBuilder.fromCurrentContextPath()
                .path("/api/v1/media/files/").build().toUriString();
    }
}
