package com.picklight.config;

import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import com.picklight.auth.JwtAuthFilter;
import com.picklight.auth.JwtService;
import com.picklight.repository.UserMapper;

/**
 * 单独放过滤器的注册，不实现 WebMvcConfigurer。
 *
 * <p>@WebMvcTest 会加载 WebMvcConfigurer 类型的配置类，如果把 Filter 的 @Bean 写在
 * AdminWebConfig 里，HealthControllerTest 这类切片测试就会被迫装配 JwtService 与 UserMapper。
 */
@Configuration
public class JwtFilterConfig {

    @Bean
    public FilterRegistrationBean<JwtAuthFilter> jwtAuthFilterRegistration(JwtService jwtService,
            UserMapper users) {
        FilterRegistrationBean<JwtAuthFilter> registration =
                new FilterRegistrationBean<>(new JwtAuthFilter(jwtService, users));
        registration.addUrlPatterns("/api/*");
        registration.setOrder(1);
        return registration;
    }
}
