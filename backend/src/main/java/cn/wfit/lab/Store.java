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
    @Insert("INSERT INTO lab_account(username,password_hash,role_name) VALUES(#{name},#{hash},#{role}) " +
            "ON DUPLICATE KEY UPDATE username=username")
    void addAccount(@Param("name") String name,@Param("hash") String hash,@Param("role") String role);

    @Select("SELECT CAST(JSON_SET(payload,'$.version',CAST(version AS CHAR CHARACTER SET utf8mb4)) " +
            "AS CHAR CHARACTER SET utf8mb4) FROM lab_record ORDER BY added_at DESC")
    List<String> all();
    @Insert("INSERT INTO lab_record(id,kind,owner_name,state_name,payload) VALUES(#{id},#{kind},#{owner},#{status},#{json})")
    void insert(@Param("id") String id,@Param("kind") String kind,@Param("owner") String owner,
                @Param("status") String status,@Param("json") String json);
    @Update("UPDATE lab_record SET state_name=#{status},payload=#{json},version=version+1 " +
            "WHERE id=#{id} AND version=#{version}")
    int update(@Param("id") String id,@Param("status") String status,@Param("json") String json,
               @Param("version") long version);
    @Delete("DELETE FROM lab_record WHERE id=#{id}")
    void delete(String id);
    @Select("SELECT kind,version,JSON_UNQUOTE(JSON_EXTRACT(payload,'$.lab')) AS lab " +
            "FROM lab_record WHERE id=#{id} FOR UPDATE")
    Map<String,Object> lockRecord(String id);

    // 单条原子 upsert 直接取得新行或已有行的排他锁，避免 INSERT IGNORE 的共享锁升级死锁。
    @Insert("INSERT INTO lab_mutex(lock_key) VALUES(#{key}) " +
            "ON DUPLICATE KEY UPDATE lock_key=lock_key")
    void lockMutex(String key);

    @Insert("INSERT INTO lab_idempotency(actor_name,scope_name,request_key,request_hash) " +
            "VALUES(#{actor},#{scope},#{key},#{hash}) " +
            "ON DUPLICATE KEY UPDATE request_key=request_key")
    void reserveIdempotency(@Param("actor") String actor,@Param("scope") String scope,
                            @Param("key") String key,@Param("hash") String hash);
    @Select("SELECT request_hash,status_code,CAST(response_json AS CHAR CHARACTER SET utf8mb4) AS response_json " +
            "FROM lab_idempotency WHERE actor_name=#{actor} AND scope_name=#{scope} AND request_key=#{key} FOR UPDATE")
    Map<String,Object> idempotency(@Param("actor") String actor,@Param("scope") String scope,@Param("key") String key);
    @Update("UPDATE lab_idempotency SET status_code=#{status},response_json=#{json} " +
            "WHERE actor_name=#{actor} AND scope_name=#{scope} AND request_key=#{key}")
    void completeIdempotency(@Param("actor") String actor,@Param("scope") String scope,@Param("key") String key,
                             @Param("status") int status,@Param("json") String json);

    @Insert("INSERT INTO lab_progress(event_id,record_id,actor_name,feedback) VALUES(#{event},#{id},#{actor},#{feedback})")
    void addProgress(@Param("event") String event,@Param("id") String id,
                     @Param("actor") String actor,@Param("feedback") String feedback);
    @Select("SELECT event_id,actor_name,feedback,DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s') AS created_at " +
            "FROM lab_progress WHERE record_id=#{id} ORDER BY created_at,event_id")
    List<Map<String,Object>> progress(String id);

    @Insert("INSERT INTO lab_file(record_id,ciphertext) VALUES(#{id},#{data})")
    void saveFile(@Param("id") String id,@Param("data") byte[] data);
    // 返回 byte[] 的映射方法会被 MyBatis 当作多行单字节结果处理，改为单行 Map 取回字节。
    @Select("SELECT ciphertext FROM lab_file WHERE record_id=#{id}")
    Map<String,Object> file(String id);
}
