package com.picklight.auth;

import java.util.Map;

import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.picklight.common.BizException;
import com.picklight.common.ErrorCode;
import com.picklight.common.Result;
import com.picklight.domain.user.User;
import com.picklight.repository.UserMapper;

/**
 * 最小登录接口：管理员与小程序用户共用。
 *
 * <p>账号模块（T-120）尚未合并到 main，这里先提供审核工作台跑通验收所需的最小实现，
 * 等 T-120 落地后把本类替换成完整版（注册、改密、刷新令牌）。
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    public record LoginRequest(String username, String password) {
    }

    private final UserMapper users;
    private final JwtService jwtService;
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder();

    public AuthController(UserMapper users, JwtService jwtService) {
        this.users = users;
        this.jwtService = jwtService;
    }

    @PostMapping("/login")
    public Result login(@RequestBody(required = false) LoginRequest body) {
        String username = body == null ? "" : String.valueOf(body.username() == null ? "" : body.username()).trim();
        String password = body == null ? "" : String.valueOf(body.password() == null ? "" : body.password());

        if (username.isEmpty() || password.isEmpty()) {
            throw new BizException(ErrorCode.VALIDATION_FAILED);
        }

        User user = users.findByUsername(username);
        if (user == null || !encoder.matches(password, user.getPassword())) {
            throw new BizException(ErrorCode.WRONG_CREDENTIALS);
        }
        if (!user.isActive()) {
            // 逻辑删除与禁用都返回同一提示，避免泄露账号状态
            throw new BizException(ErrorCode.ACCOUNT_DISABLED);
        }

        return Result.ok(Map.of(
                "token", jwtService.issue(user),
                "user", Map.of(
                        "id", user.getId(),
                        "username", user.getUsername(),
                        "role", user.getRole(),
                        "status", user.getStatus())));
    }
}
