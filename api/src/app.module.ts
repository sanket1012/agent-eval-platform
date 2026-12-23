import { Module } from '@nestjs/common';
import { AnalysisController } from './analysis.controller';
import { Catalog } from './catalog.service';
import { ConfigsController } from './configs.controller';
import { Db } from './db.service';
import { ExperimentsController } from './experiments.controller';
import { SeedService } from './seed';
import { TasksController } from './tasks.controller';
import { TrialsController } from './trials.controller';

@Module({
  controllers: [AnalysisController, TasksController, ConfigsController, ExperimentsController, TrialsController],
  providers: [Db, Catalog, SeedService],
})
export class AppModule {}
