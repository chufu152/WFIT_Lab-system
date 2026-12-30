package cn.wfit.lab;

import java.util.*;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.jdbc.core.JdbcTemplate;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import com.nimbusds.jose.jwk.source.ImmutableSecret;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.web.SecurityFilterChain;

@EnableScheduling
@SpringBootApplication
public class Application {
    public static void main(String[] args){SpringApplication.run(Application.class,args);}

    @Bean BCryptPasswordEncoder passwords(){return new BCryptPasswordEncoder(12);}
    @Bean SecretKey jwtKey(@Value("${wfit.jwt}") String text,@Value("${wfit.files}") String other){
        byte[] bytes=Base64.getDecoder().decode(text);
        if(bytes.length!=32 || Arrays.equals(bytes,Base64.getDecoder().decode(other)))
            throw new IllegalArgumentException("需要两份不同的 32 字节密钥");
        return new SecretKeySpec(bytes,"HmacSHA256");
    }
    @Bean FileBox files(@Value("${wfit.files}") String key){return new FileBox(Base64.getDecoder().decode(key));}
    @Bean JwtEncoder encoder(SecretKey key){return new NimbusJwtEncoder(new ImmutableSecret<>(key));}
    @Bean JwtDecoder decoder(SecretKey key,JdbcTemplate sql,@Value("${WFIT_DEMO_ACCOUNTS:false}") boolean demo){
        var decoder=NimbusJwtDecoder.withSecretKey(key).macAlgorithm(MacAlgorithm.HS256).build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithIssuer("wfit"));
        return token->{
            Jwt jwt=decoder.decode(token);
            String name=jwt.getSubject();
            if(name==null || jwt.getId()==null || jwt.getExpiresAt()==null ||
               !jwt.getExpiresAt().isAfter(java.time.Instant.now()) ||
               (!demo && Access.RESERVED.contains(name.toLowerCase(Locale.ROOT))) ||
               sql.queryForObject("SELECT COUNT(*) FROM lab_session s JOIN lab_account a ON s.username=a.username "+
                "AND s.role_name=a.role_name LEFT JOIN lab_disabled d ON d.username=s.username "+
                "WHERE s.jti=? AND s.username=? AND s.expires_at>NOW(6) AND d.username IS NULL",
                Integer.class,jwt.getId(),name)!=1)throw new BadJwtException("会话已失效");
            return jwt;
        };
    }
    @Bean SecurityFilterChain security(HttpSecurity http) throws Exception {
        return http.csrf(c->c.disable())
            .sessionManagement(s->s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a->a.requestMatchers(HttpMethod.POST,"/api/v1/login").permitAll()
                .requestMatchers("/api/**").authenticated().anyRequest().permitAll())
            .oauth2ResourceServer(o->o.jwt(j->{})).build();
    }
}
