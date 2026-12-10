package com.picklight.repository;

import java.util.List;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.picklight.domain.user.User;

@Mapper
public interface UserMapper extends BaseMapper<User> {

    String PAGE_WHERE = """
            <where>
              <if test="keyword != null and keyword != ''">
                AND LOWER(username) LIKE CONCAT('%', LOWER(#{keyword}), '%')
              </if>
              <if test="status != null and status != ''">
                AND status = #{status}
              </if>
            </where>
            """;

    /** 管理端用户分页：total 必须与同一个 where 条件一致，避免「翻页条数对不上」。 */
    @Select("<script>SELECT * FROM users " + PAGE_WHERE
            + " ORDER BY id DESC LIMIT #{limit} OFFSET #{offset}</script>")
    List<User> page(@Param("keyword") String keyword, @Param("status") String status,
            @Param("limit") int limit, @Param("offset") int offset);

    @Select("<script>SELECT COUNT(*) FROM users " + PAGE_WHERE + "</script>")
    long countByFilter(@Param("keyword") String keyword, @Param("status") String status);

    @Select("SELECT * FROM users WHERE username = #{username}")
    User findByUsername(@Param("username") String username);
}
