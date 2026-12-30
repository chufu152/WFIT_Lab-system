package cn.wfit.lab;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.*;
import org.springframework.boot.availability.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
public class Access implements ApplicationRunner {
    static final Set<String> RESERVED=Set.of("admin","teacher","student","worker");
    private final Store db;
    private final JdbcTemplate sql;
    private final TransactionTemplate tx;
    private final BCryptPasswordEncoder bcrypt;
    private final JwtEncoder encoder;
    private final String dummy;
    private final ApplicationAvailability availability;
    @Value("${WFIT_DEMO_ACCOUNTS:false}") boolean demo;
    @Value("${WFIT_ACCOUNTS_FILE:}") String roster;
    @Value("${WFIT_JWT_TTL:900}") int ttl;

    Access(Store db,JdbcTemplate sql,TransactionTemplate tx,BCryptPasswordEncoder bcrypt,
           JwtEncoder encoder,ApplicationAvailability availability) {
        this.db=db;this.sql=sql;this.tx=tx;this.bcrypt=bcrypt;this.encoder=encoder;
        this.availability=availability;
        this.dummy=bcrypt.encode(UUID.randomUUID().toString());
    }

    public void run(ApplicationArguments args) throws Exception {
        if(ttl<60 || ttl>900) throw new IllegalArgumentException("JWT 有效期应为 60–900 秒");
        if(demo && !roster.isBlank()) throw new IllegalArgumentException("演示和实名导入不能同时启用");
        if(demo) {
            for(String name:new TreeSet<>(RESERVED)){
                String role=name.toUpperCase(Locale.ROOT);
                String password=System.getenv("WFIT_"+role+"_PASSWORD");
                if(password==null || db.role(name)!=null) continue;
                if(password.length()<12 || password.getBytes(StandardCharsets.UTF_8).length>72)
                    throw new IllegalArgumentException("初始密码长度不符合要求");
                db.addAccount(name,bcrypt.encode(password),role);
            }
        } else if(!roster.isBlank()){
            var people=new TreeMap<String,String[]>();
            for(String line:Files.readAllLines(Path.of(roster))){
                if(line.isBlank()) continue;
                var p=line.strip().split(",",-1);
                if(p.length!=3 || !p[0].matches("[A-Za-z0-9._-]{1,80}") ||
                    RESERVED.contains(p[0].toLowerCase(Locale.ROOT)) ||
                    !RESERVED.contains(p[1].toLowerCase(Locale.ROOT)) ||
                    !p[1].equals(p[1].toUpperCase(Locale.ROOT)) ||
                    !p[2].matches("[$]2[aby][$]12[$][./A-Za-z0-9]{53}") ||
                    people.putIfAbsent(p[0],p)!=null)
                    throw new IllegalArgumentException("人员清单格式错误、重复或包含保留账号");
            }
            tx.executeWithoutResult(status->people.forEach((name,p)->{
                db.addAccount(name,p[2],p[1]);
                if(!p[1].equals(db.role(name)) || !p[2].equals(db.hash(name)))
                    throw new IllegalStateException("已有账号与清单冲突，请通过运维流程调整");
            }));
        }
        if(!demo && sql.queryForObject("SELECT COUNT(*) FROM lab_account a LEFT JOIN lab_disabled d ON d.username=a.username "+
                "WHERE a.role_name='ADMIN' AND a.username NOT IN ('admin','teacher','student','worker') AND d.username IS NULL",Long.class)==0)
            throw new IllegalStateException("正式环境须先配置具名管理员 WFIT_ACCOUNTS_FILE");
    }

    @GetMapping("/readyz")
    public ResponseEntity<Void> ready(){
        try{
            if(availability.getReadinessState()==ReadinessState.ACCEPTING_TRAFFIC &&
               sql.queryForObject("SELECT COUNT(*) FROM lab_maintenance WHERE id=1",Integer.class)==1)
                return ResponseEntity.ok().build();
        }catch(org.springframework.dao.DataAccessException ignored){}
        return ResponseEntity.status(503).build();
    }

    // Reserve before expensive verification. No row lock remains held during BCrypt.
    private int reserve(String key,int max){
        return tx.execute(s->{
            sql.update("INSERT INTO lab_login_limit(bucket,attempts,deadline) VALUES (?,1,NOW(6)+INTERVAL 15 MINUTE) "+
                "ON DUPLICATE KEY UPDATE attempts=IF(deadline<=NOW(6),1,LEAST(1000,attempts+1)), "+
                "deadline=IF(deadline<=NOW(6),NOW(6)+INTERVAL 15 MINUTE,deadline)",key);
            return sql.queryForObject("SELECT IF(attempts>?,GREATEST(1,TIMESTAMPDIFF(SECOND,NOW(6),deadline)+1),0) "+
                    "FROM lab_login_limit WHERE bucket=?",Integer.class,max,key);
        });
    }
    private ResponseEntity<?> throttled(int delay){
        return ResponseEntity.status(429).header("Retry-After",String.valueOf(delay))
            .body(Map.of("message","登录尝试过多，请稍后重试"));
    }
    @PostMapping("/api/v1/login")
    public ResponseEntity<?> login(@RequestBody Map<String,String> input,HttpServletRequest request){
        String name=Objects.toString(input.get("username"),"").strip();
        String pass=Objects.toString(input.get("password"),"");
        boolean legal=name.matches("[A-Za-z0-9._-]{1,80}") && (demo || !RESERVED.contains(name.toLowerCase(Locale.ROOT)));
        String ip="ip:"+request.getRemoteAddr(),user="user:"+(legal?name:"!");
        int wait=reserve(ip,50);
        if(wait>0)return throttled(wait);
        wait=reserve(user,5);
        if(wait>0)return throttled(wait);
        String hash=db.activeHash(legal?name:"!");
        boolean known=legal && hash!=null && hash.matches("[$]2[aby][$]12[$][./A-Za-z0-9]{53}");
        boolean valid=!pass.isBlank() && pass.getBytes(StandardCharsets.UTF_8).length<=72;
        boolean matched=bcrypt.matches(valid?pass:"invalid",known?hash:dummy);
        if(!(known && valid && matched))
            return ResponseEntity.status(401).body(Map.of("message","账号或密码错误"));
        sql.update("UPDATE lab_login_limit SET attempts=GREATEST(0,attempts-1) WHERE bucket=?",ip);
        sql.update("DELETE FROM lab_login_limit WHERE bucket=?",user);
        var now=Instant.now().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        String id=UUID.randomUUID().toString(),role=db.role(name);
        var claims=JwtClaimsSet.builder().issuer("wfit").id(id).subject(name).issuedAt(now).expiresAt(now.plusSeconds(ttl)).build();
        String token=encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(),claims)).getTokenValue();
        int added=sql.update("INSERT INTO lab_session(jti,username,role_name,expires_at) "+
            "SELECT ?,a.username,a.role_name,FROM_UNIXTIME(?) FROM lab_account a LEFT JOIN lab_disabled d ON d.username=a.username "+
            "WHERE a.username=? AND a.password_hash=? AND a.role_name=? AND d.username IS NULL",
            id,now.getEpochSecond()+ttl,name,hash,role);
        if(added!=1)return ResponseEntity.status(401).build();
        return ResponseEntity.ok(Map.of("token",token,"username",name,"role",role));
    }
    @PostMapping("/api/v1/logout")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void logout(@AuthenticationPrincipal Jwt jwt){
        sql.update("DELETE FROM lab_session WHERE jti=? AND username=?",jwt.getId(),jwt.getSubject());
    }
}
