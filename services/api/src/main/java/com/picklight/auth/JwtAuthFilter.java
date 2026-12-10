package com.picklight.auth;

import java.io.IOException;
import java.security.Principal;

import org.springframework.web.filter.OncePerRequestFilter;

import com.picklight.domain.user.User;
import com.picklight.repository.UserMapper;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;

/**
 * 解析 Bearer 令牌并把当前用户放到请求里。
 *
 * <p>每次请求都回查一次账号状态：管理员把某人禁用或删除后，他手上的旧令牌会立即失效，
 * 而不是等到令牌自然过期——这是 #121「禁用后会话失效」的落点。
 *
 * <p>刻意不加 @Component：它由 AdminWebConfig 显式注册成 Filter，
 * 避免 @WebMvcTest 切片测试（如 HealthControllerTest）被迫装配 JwtService / UserMapper。
 */
public class JwtAuthFilter extends OncePerRequestFilter {

    public static final String ATTRIBUTE = "picklight.currentUser";

    private final JwtService jwtService;
    private final UserMapper users;

    public JwtAuthFilter(JwtService jwtService, UserMapper users) {
        this.jwtService = jwtService;
        this.users = users;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
            FilterChain chain) throws ServletException, IOException {
        String header = request.getHeader("Authorization");
        User current = null;

        if (header != null && header.startsWith("Bearer ")) {
            String token = header.substring(7).trim();
            current = jwtService.parse(token)
                    .map(claims -> users.selectById(claims.userId()))
                    .filter(user -> user != null && !User.STATUS_DELETED.equals(user.getStatus())
                            && !User.STATUS_DISABLED.equals(user.getStatus()))
                    .orElse(null);
        }

        if (current == null) {
            chain.doFilter(request, response);
            return;
        }

        request.setAttribute(ATTRIBUTE, current);
        User resolved = current;
        HttpServletRequest wrapped = new HttpServletRequestWrapper(request) {
            @Override
            public Principal getUserPrincipal() {
                return () -> String.valueOf(resolved.getId());
            }
        };
        chain.doFilter(wrapped, response);
    }
}
