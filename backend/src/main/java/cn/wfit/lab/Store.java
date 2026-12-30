package cn.wfit.lab;

import org.apache.ibatis.annotations.*;
import java.util.List;
import java.util.Map;

@Mapper
public interface Store {
    @Select("SELECT role_name FROM lab_account WHERE username=#{username}")
    String role(String username);
    @Select("SELECT password_hash FROM lab_account WHERE username=#{username}")
    String hash(String username);
    @Insert("INSERT INTO lab_account VALUES (#{name},#{hash},#{role})")
    void addAccount(@Param("name") String name,@Param("hash") String hash,@Param("role") String role);

    @Select("SELECT id FROM lab_lock WHERE id=1 FOR UPDATE")
    int lock();
    @Select("SELECT CAST(payload AS CHAR CHARACTER SET utf8mb4) FROM lab_record ORDER BY added_at DESC")
    List<String> all();
    @Insert("INSERT INTO lab_record(id,kind,owner_name,state_name,payload) VALUES(#{id},#{kind},#{owner},#{status},#{json})")
    void insert(@Param("id") String id,@Param("kind") String kind,@Param("owner") String owner,
                @Param("status") String status,@Param("json") String json);
    @Update("UPDATE lab_record SET state_name=#{status},payload=#{json} WHERE id=#{id}")
    void update(@Param("id") String id,@Param("status") String status,@Param("json") String json);
    @Delete("DELETE FROM lab_record WHERE id=#{id}")
    void delete(String id);
    @Insert("INSERT INTO lab_file(record_id,ciphertext) VALUES(#{id},#{data})")
    void saveFile(@Param("id") String id,@Param("data") byte[] data);
    // 返回 byte[] 的映射方法会被 MyBatis 当作多行单字节结果处理，改为单行 Map 取回字节。
    @Select("SELECT ciphertext FROM lab_file WHERE record_id=#{id}")
    Map<String,Object> file(String id);
}
