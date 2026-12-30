package cn.wfit.lab;

import static org.junit.jupiter.api.Assertions.*;
import java.util.UUID;
import java.util.concurrent.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
@EnabledIfEnvironmentVariable(named="WFIT_CLEANUP_TEST",matches="isolated")
class MaintenanceTest {
    @Autowired JdbcTemplate db;
    @Autowired Maintenance maintenance;
    @Test void cleanupKeepsLiveAndPending() throws Exception {
        assertEquals("wfit_cleanup_test",db.queryForObject("SELECT DATABASE()",String.class));
        String actor="check-"+UUID.randomUUID();
        try {
            db.update("""
                INSERT INTO lab_idempotency(actor_name,scope_name,request_key,request_hash,status_code,created_at)
                VALUES (?,'TEST','old','a',204,NOW()-INTERVAL 8 DAY),
                       (?,'TEST','fresh','b',200,NOW()-INTERVAL 7 DAY+INTERVAL 1 HOUR),
                       (?,'TEST','pending','c',NULL,NOW()-INTERVAL 9 DAY)
                """,actor,actor,actor);
            var first=CompletableFuture.runAsync(maintenance::cleanup);
            var second=CompletableFuture.runAsync(maintenance::cleanup);
            CompletableFuture.allOf(first,second).get(15,TimeUnit.SECONDS);
            maintenance.cleanup();
            assertEquals(java.util.List.of("fresh","pending"),db.queryForList(
                "SELECT request_key FROM lab_idempotency WHERE actor_name=? ORDER BY request_key",String.class,actor));
        } finally {
            db.update("DELETE FROM lab_idempotency WHERE actor_name=?",actor);
        }
    }
}
