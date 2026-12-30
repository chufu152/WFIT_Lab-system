package cn.wfit.lab;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.slf4j.LoggerFactory;

@Component
public class Maintenance {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    public Maintenance(JdbcTemplate db,TransactionTemplate tx){this.db=db;this.tx=tx;}

    @Scheduled(cron="0 0 * * * *",zone="Asia/Shanghai")
    public void cleanup(){
        int total=0;
        for(int i=0;i<20;i++){
            int count=tx.execute(s->{
                // Lock is released on commit. Other instances skip the locked batch.
                if(db.queryForList("SELECT id FROM lab_maintenance WHERE id=1 FOR UPDATE SKIP LOCKED").isEmpty())return 0;
                int n=db.update("DELETE FROM lab_idempotency WHERE created_at < NOW(6)-INTERVAL 7 DAY "+
                    "AND status_code IS NOT NULL ORDER BY created_at LIMIT 500");
                n+=db.update("DELETE FROM lab_session WHERE expires_at<=NOW(6) ORDER BY expires_at LIMIT 500");
                n+=db.update("DELETE FROM lab_login_limit WHERE deadline<=NOW(6) ORDER BY deadline LIMIT 500");
                return n;
            });
            total+=count;
            if(count<500)break;
        }
        LoggerFactory.getLogger(Maintenance.class).info("Expired rows removed: {}",total);
    }
}
