package com.picklight.auth;

import org.springframework.web.servlet.HandlerInterceptor;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * /admin/** 统一要求 ADMIN 身份：未登录 401，非管理员 403。
 * 用拦截器而不是在每个方法里判断，避免漏掉新增的管理接口。
 */
public class AdminInterceptor implements HandlerInterceptor {

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        // 浏览器的 CORS 预检不带凭据，放行交给 CORS 处理器，否则管理端跨域直接挂
        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            return true;
        }
        CurrentUser.requireAdmin(request);
        return true;
    }
}
