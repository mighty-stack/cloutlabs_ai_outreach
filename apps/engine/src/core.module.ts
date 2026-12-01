import { Global, Module } from '@nestjs/common';
import { CONFIG, loadConfig } from './config/config';
import { Db } from './db/db.service';
import { MailService } from './messaging/mail.service';
import { QueueService } from './queues/queue.service';
import { RedisService } from './redis/redis.service';
import { SitesService } from './sites/sites.service';

/** Shared services used by the outreach API and worker. */
@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    Db,
    RedisService,
    SitesService,
    MailService,
    QueueService,
  ],
  exports: [CONFIG, Db, RedisService, SitesService, MailService, QueueService],
})
export class CoreModule {}
