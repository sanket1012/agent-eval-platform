import { Module } from '@nestjs/common';
import { Catalog } from './catalog.service';
import { ConfigsController } from './configs.controller';
import { Db } from './db.service';
import { ExperimentsController } from './experiments.controller';
import { TasksController } from './tasks.controller';
import { TrialsController } from './trials.controller';

@Module({
  controllers: [TasksController, ConfigsController, ExperimentsController, TrialsController],
  providers: [Db, Catalog],
})
export class AppModule {}
