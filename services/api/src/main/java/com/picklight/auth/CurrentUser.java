package com.picklight.auth;

import com.picklight.common.BizException;
import com.picklight.common.ErrorCode;
import com.picklight.domain.user.User;

import jakarta.servlet.http.HttpServletRequest;

/** 取当前登录用户的统一入口，避免每个 controller 各写一遍空判断。 */
public final class CurrentUser {

    private CurrentUser() {
    }

    public static User of(HttpServletRequest request) {
        Object value = request.getAttribute(JwtAuthFilter.ATTRIBUTE);
        return value instanceof User user ? user : null;
    }

    public static User require(HttpServletRequest request) {
        User user = of(request);
        if (user == null) {
            throw new BizException(ErrorCode.UNAUTHORIZED);
        }
        return user;
    }

    public static User requireAdmin(HttpServletRequest request) {
        User user = require(request);
        if (!user.isAdmin()) {
            throw new BizException(ErrorCode.FORBIDDEN);
        }
        return user;
    }
}
