import { Inject, Injectable } from '@nestjs/common'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { ResourceView } from '@/app/catalog/resources/types/resource.types'

@Injectable()
export class ResourcesRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	findAll(): Promise<ResourceView[]> {
		return this.prisma.resource.findMany({
			orderBy: { code: 'asc' },
			select: { id: true, code: true, name: true, baseUnit: true },
		})
	}
}
