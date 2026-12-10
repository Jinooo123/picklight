package com.picklight.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.picklight.domain.user.User;

/**
 * 最小可用的 JWT 签发与校验（HS256）。
 *
 * <p>刻意不引入第三方 JWT 库：项目只需要「签一个能带 userId/role 的令牌」，
 * 用 JDK 自带的 HMAC + Base64URL 就够，少一个依赖少一处版本风险。
 * 密钥通过 picklight.jwt.secret 注入，默认值只用于本地开发。
 */
@Service
public class JwtService {

    private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder DECODER = Base64.getUrlDecoder();

    private final byte[] secret;
    private final long ttlSeconds;
    private final ObjectMapper mapper;

    public JwtService(
            @Value("${picklight.jwt.secret:picklight-dev-secret-please-change}") String secret,
            @Value("${picklight.jwt.ttl-seconds:43200}") long ttlSeconds,
            ObjectMapper mapper) {
        this.secret = secret.getBytes(StandardCharsets.UTF_8);
        this.ttlSeconds = ttlSeconds;
        this.mapper = mapper;
    }

    public record Claims(long userId, String username, String role) {
    }

    public String issue(User user) {
        try {
            Map<String, Object> header = new LinkedHashMap<>();
            header.put("alg", "HS256");
            header.put("typ", "JWT");

            long now = Instant.now().getEpochSecond();
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("sub", String.valueOf(user.getId()));
            payload.put("name", user.getUsername());
            payload.put("role", user.getRole());
            payload.put("iat", now);
            payload.put("exp", now + ttlSeconds);

            String head = ENCODER.encodeToString(mapper.writeValueAsBytes(header));
            String body = ENCODER.encodeToString(mapper.writeValueAsBytes(payload));
            String signingInput = head + "." + body;
            return signingInput + "." + ENCODER.encodeToString(sign(signingInput));
        } catch (Exception error) {
            throw new IllegalStateException("签发令牌失败", error);
        }
    }

    public Optional<Claims> parse(String token) {
        if (token == null || token.isBlank()) {
            return Optional.empty();
        }
        try {
            String[] parts = token.split("\\.");
            if (parts.length != 3) {
                return Optional.empty();
            }
            String signingInput = parts[0] + "." + parts[1];
            if (!MessageDigest.isEqual(sign(signingInput), DECODER.decode(parts[2]))) {
                return Optional.empty();
            }
            JsonNode node = mapper.readTree(DECODER.decode(parts[1]));
            long exp = node.path("exp").asLong(0);
            if (exp > 0 && exp < Instant.now().getEpochSecond()) {
                return Optional.empty();
            }
            return Optional.of(new Claims(
                    node.path("sub").asLong(),
                    node.path("name").asText(""),
                    node.path("role").asText(User.ROLE_USER)));
        } catch (Exception error) {
            return Optional.empty();
        }
    }

    public long getTtlSeconds() {
        return ttlSeconds;
    }

    private byte[] sign(String input) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret, "HmacSHA256"));
        return mac.doFinal(input.getBytes(StandardCharsets.UTF_8));
    }
}
